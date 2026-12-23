import type {
  ExportHistoryView,
  ExportOptions,
  ExportPreviewResult,
  ExportRunResult,
  PreferencePairView,
  TrajectoryView,
} from "../shared/types.ts";
import { listPairs, listTrajectories } from "./analytics.ts";
import { isEligibleForDefaultPreferenceExport } from "./classifier.ts";
import type { AuthorLabDb } from "./db.ts";
import { csvEscape, newId, normalizeDateUpperBound, nowIso, sha256 } from "./utils.ts";

const PREFERENCE_FIELDS = [
  "sample_id",
  "group_id",
  "work_id",
  "chapter_id",
  "source_type",
  "origin_kind",
  "alignment_kind",
  "alignment_confidence",
  "change_type",
  "context_before",
  "context_after",
  "original_text",
  "revised_text",
  "final_text",
  "chosen",
  "rejected",
  "preference_label",
  "label_strength",
  "author_confirmed",
  "training_allowed",
  "length_delta",
  "length_relation",
  "feedback_tags",
  "provider",
  "model",
  "policy",
  "created_at",
] as const;

const TRAJECTORY_FIELDS = [
  "trajectory_id",
  "group_id",
  "work_id",
  "chapter_id",
  "doc_path",
  "suggestion_id",
  "source_type",
  "lifecycle_state",
  "correlation_status",
  "alignment_confidence",
  "stabilization_basis",
  "stabilization_confidence",
  "change_type",
  "context_before",
  "context_after",
  "original_text",
  "proposed_text",
  "final_text",
  "provider",
  "model",
  "policy",
  "event_count",
  "events",
  "feedback",
  "started_at",
  "updated_at",
] as const;

const METADATA_ONLY_FIELDS = [
  "sample_id",
  "group_id",
  "work_id",
  "chapter_id",
  "origin_kind",
  "source_type",
  "alignment_kind",
  "alignment_confidence",
  "change_type",
  "preference_label",
  "label_strength",
  "author_confirmed",
  "training_allowed",
  "review_status",
  "excluded",
  "is_duplicate",
  "length_delta",
  "length_relation",
  "feedback_tag_count",
  "has_feedback_note",
  "provider",
  "model",
  "policy",
  "created_at",
] as const;

function selectPairsForExport(db: AuthorLabDb, options: ExportOptions): {
  selected: PreferencePairView[];
  totalAvailable: number;
  excludedByDefault: number;
  warnings: string[];
} {
  const all = listPairs(db, {
    workId: options.workId,
    from: options.from,
    to: options.to,
    limit: 200,
    offset: 0,
  });

  // Load remaining pages deterministically if >200
  const items: PreferencePairView[] = [...all.items];
  while (items.length < all.total) {
    const page = listPairs(db, {
      workId: options.workId,
      from: options.from,
      to: options.to,
      limit: 200,
      offset: items.length,
    });
    if (page.items.length === 0) break;
    items.push(...page.items);
  }

  // Sort deterministically by sampleId for reproducible exports
  items.sort((a, b) => a.sampleId.localeCompare(b.sampleId));

  const active = items.filter((p) => !p.superseded);
  const warnings: string[] = [];

  if (options.exportType === "metadata_only") {
    const filtered = active.filter((p) => {
      if (!options.includeExcluded && p.excluded) return false;
      if (!options.includeDuplicates && p.isDuplicate) return false;
      return true;
    });
    return {
      selected: filtered,
      totalAvailable: active.length,
      excludedByDefault: active.length - filtered.length,
      warnings: ["仅导出统计与元数据字段，不包含任何正文、提示词、回复或笔记文本。"],
    };
  }

  const includeUnconfirmed = Boolean(options.includeUnconfirmed);
  const includeWeakLabels = Boolean(options.includeWeakLabels);
  const includeExcluded = Boolean(options.includeExcluded);
  const includeDuplicates = Boolean(options.includeDuplicates);

  const selected = active.filter((p) => {
    if (!includeExcluded && p.excluded) return false;
    if (!includeDuplicates && p.isDuplicate) return false;

    if (!includeUnconfirmed && !includeWeakLabels) {
      return isEligibleForDefaultPreferenceExport({
        reviewStatus: p.reviewStatus,
        authorConfirmed: p.authorConfirmed,
        trainingAllowed: p.trainingAllowed,
        excluded: p.excluded,
        isDuplicate: p.isDuplicate,
        superseded: p.superseded,
        sourceType: p.sourceType,
        chosenText: p.chosenText,
        rejectedText: p.rejectedText,
        preferenceLabel: p.preferenceLabel,
      });
    }

    // Opt-in relaxed mode still strictly rejects unconfirmed AI becoming chosen automatically
    // and never exports empty/identical chosen===rejected or non-binary judgments as valid preference pairs.
    if (p.sourceType === "ai_unconfirmed" && !p.authorConfirmed) {
      return false;
    }
    if (p.preferenceLabel !== "original_better" && p.preferenceLabel !== "revised_better") {
      return false;
    }
    if (!p.chosenText.trim() || !p.rejectedText.trim() || p.chosenText.trim() === p.rejectedText.trim()) {
      return false;
    }
    if (!includeUnconfirmed && (!p.authorConfirmed || p.reviewStatus !== "confirmed" || !p.trainingAllowed)) {
      return false;
    }
    if (!includeWeakLabels && p.labelStrength !== "explicit") {
      return false;
    }
    return true;
  });

  if (includeUnconfirmed) {
    warnings.push("已开启「包含未确认样本」：导出结果包含尚未由作者显式确认的候选样本，请谨慎用于训练。");
  }
  if (includeWeakLabels) {
    warnings.push("已开启「包含弱标签」：导出结果包含隐式标签样本，建议仅用于分析或二次审阅。");
  }
  if (selected.length === 0) {
    warnings.push("当前筛选条件下没有可导出样本。默认偏好导出仅包含已确认、允许训练、非重复且正负例清晰的样本。");
  }

  return {
    selected,
    totalAvailable: active.length,
    excludedByDefault: active.length - selected.length,
    warnings,
  };
}

function selectTrajectoriesForExport(db: AuthorLabDb, options: ExportOptions): {
  selected: TrajectoryView[];
  totalAvailable: number;
  warnings: string[];
} {
  const first = listTrajectories(db, { workId: options.workId, limit: 200, offset: 0 });
  const items: TrajectoryView[] = [...first.items];
  while (items.length < first.total) {
    const page = listTrajectories(db, { workId: options.workId, limit: 200, offset: items.length });
    if (page.items.length === 0) break;
    items.push(...page.items);
  }
  const upperTo = options.to ? normalizeDateUpperBound(options.to) : "";
  const filtered = items.filter((t) => {
    if (options.from && t.startedAt < options.from) return false;
    if (upperTo && t.startedAt > upperTo) return false;
    return true;
  });
  filtered.sort((a, b) => a.id.localeCompare(b.id));
  const warnings = filtered.length === 0 ? ["当前筛选条件下没有可导出的修改轨迹。"] : [];
  return { selected: filtered, totalAvailable: items.length, warnings };
}

function pairToPreferenceRecord(p: PreferencePairView): Record<string, unknown> {
  return {
    sample_id: p.sampleId,
    group_id: p.groupId,
    work_id: p.workId,
    chapter_id: p.chapterId,
    source_type: p.sourceType,
    origin_kind: p.originKind,
    alignment_kind: p.alignmentKind,
    alignment_confidence: p.alignmentConfidence,
    change_type: p.changeType,
    context_before: p.contextBefore,
    context_after: p.contextAfter,
    original_text: p.originalText,
    revised_text: p.revisedText,
    final_text: p.finalText,
    chosen: p.chosenText,
    rejected: p.rejectedText,
    preference_label: p.preferenceLabel,
    label_strength: p.labelStrength,
    author_confirmed: p.authorConfirmed,
    training_allowed: p.trainingAllowed,
    length_delta: p.lengthDelta,
    length_relation: p.lengthRelation,
    feedback_tags: p.feedbackTags,
    provider: p.provider,
    model: p.model,
    policy: p.policy,
    created_at: p.createdAt,
  };
}

function pairToMetadataRecord(p: PreferencePairView): Record<string, unknown> {
  return {
    sample_id: p.sampleId,
    group_id: p.groupId,
    work_id: p.workId,
    chapter_id: p.chapterId,
    origin_kind: p.originKind,
    source_type: p.sourceType,
    alignment_kind: p.alignmentKind,
    alignment_confidence: p.alignmentConfidence,
    change_type: p.changeType,
    preference_label: p.preferenceLabel,
    label_strength: p.labelStrength,
    author_confirmed: p.authorConfirmed,
    training_allowed: p.trainingAllowed,
    review_status: p.reviewStatus,
    excluded: p.excluded,
    is_duplicate: p.isDuplicate,
    length_delta: p.lengthDelta,
    length_relation: p.lengthRelation,
    feedback_tag_count: p.feedbackTags.length,
    has_feedback_note: Boolean(p.feedbackNote.trim()),
    provider: p.provider,
    model: p.model,
    policy: p.policy,
    created_at: p.createdAt,
  };
}

function trajectoryToRecord(t: TrajectoryView): Record<string, unknown> {
  return {
    trajectory_id: t.id,
    group_id: t.groupId,
    work_id: t.workId,
    chapter_id: t.chapterId,
    doc_path: t.docPath,
    suggestion_id: t.suggestionId,
    source_type: t.sourceType,
    lifecycle_state: t.lifecycleState,
    correlation_status: t.correlationStatus,
    alignment_confidence: t.alignmentConfidence,
    stabilization_basis: t.stabilizationBasis,
    stabilization_confidence: t.stabilizationConfidence,
    change_type: t.changeType,
    context_before: t.contextBefore,
    context_after: t.contextAfter,
    original_text: t.originalText,
    proposed_text: t.proposedText,
    final_text: t.finalText,
    provider: t.provider,
    model: t.model,
    policy: t.policy,
    event_count: t.events.length,
    events: t.events.map((e) => ({
      id: e.id,
      event_type: e.eventType,
      source_type: e.sourceType,
      state_before: e.stateBefore,
      state_after: e.stateAfter,
      basis: e.basis,
      confidence: e.confidence,
      created_at: e.createdAt,
    })),
    feedback: t.feedback.map((f) => ({
      suggestion_id: f.suggestionId,
      tags: f.tags,
      note: f.note,
      created_at: f.createdAt,
    })),
    started_at: t.startedAt,
    updated_at: t.updatedAt,
  };
}

function serializeRecords(
  records: Array<Record<string, unknown>>,
  fields: readonly string[],
  format: ExportOptions["format"]
): { content: string; mimeType: string; ext: string } {
  if (format === "jsonl") {
    return {
      content: records.map((r) => JSON.stringify(r)).join("\n") + (records.length > 0 ? "\n" : ""),
      mimeType: "application/x-ndjson",
      ext: "jsonl",
    };
  }
  if (format === "json") {
    return {
      content: JSON.stringify(records, null, 2) + "\n",
      mimeType: "application/json",
      ext: "json",
    };
  }
  // CSV
  const header = fields.map((f) => csvEscape(f)).join(",");
  const lines = records.map((r) =>
    fields
      .map((f) => {
        const val = r[f];
        if (Array.isArray(val) || (val && typeof val === "object")) {
          return csvEscape(JSON.stringify(val));
        }
        return csvEscape(val);
      })
      .join(",")
  );
  return {
    content: [header, ...lines].join("\n") + "\n",
    mimeType: "text/csv;charset=utf-8",
    ext: "csv",
  };
}

function computeDeterminismKey(options: ExportOptions, ids: string[]): string {
  return sha256(
    JSON.stringify({
      exportType: options.exportType,
      format: options.format,
      workId: options.workId ?? "",
      from: options.from ?? "",
      to: options.to ? normalizeDateUpperBound(options.to) : "",
      includeUnconfirmed: Boolean(options.includeUnconfirmed),
      includeWeakLabels: Boolean(options.includeWeakLabels),
      includeExcluded: Boolean(options.includeExcluded),
      includeDuplicates: Boolean(options.includeDuplicates),
      ids,
    })
  ).slice(0, 24);
}

export function previewExport(db: AuthorLabDb, options: ExportOptions): ExportPreviewResult {
  if (options.exportType === "full_trajectories") {
    const sel = selectTrajectoriesForExport(db, options);
    return {
      exportType: options.exportType,
      format: options.format,
      fields: [...TRAJECTORY_FIELDS],
      sampleCount: sel.selected.length,
      totalAvailable: sel.totalAvailable,
      excludedByDefault: sel.totalAvailable - sel.selected.length,
      textScope: "包含修改轨迹中的上下文、原文、建议稿、最终稿及事件时间线（本地文件导出，不联网）。",
      privacyNotice: "请妥善保管导出文件，插件不会上传或共享任何数据。",
      warnings: sel.warnings,
      determinismKey: computeDeterminismKey(
        options,
        sel.selected.map((t) => t.id)
      ),
    };
  }

  const sel = selectPairsForExport(db, options);
  const isMeta = options.exportType === "metadata_only";
  return {
    exportType: options.exportType,
    format: options.format,
    fields: isMeta ? [...METADATA_ONLY_FIELDS] : [...PREFERENCE_FIELDS],
    sampleCount: sel.selected.length,
    totalAvailable: sel.totalAvailable,
    excludedByDefault: sel.excludedByDefault,
    textScope: isMeta
      ? "零正文模式：仅导出样本 ID、分组 ID、分类标签、长度变化、状态与时间戳。"
      : "包含所选偏好对的上下文、原文、修改稿、最终稿、chosen/rejected 与反馈标签（本地导出，不联网）。",
    privacyNotice: isMeta
      ? "本文件不包含任何小说/剧本正文、建议内容、提示词或作者备注。"
      : "请妥善保管包含正文的导出文件；插件默认不联网且不跨作品共享。",
    warnings: sel.warnings,
    determinismKey: computeDeterminismKey(
      options,
      sel.selected.map((p) => p.sampleId)
    ),
  };
}

export function runExport(db: AuthorLabDb, options: ExportOptions): ExportRunResult {
  let records: Array<Record<string, unknown>> = [];
  let fields: readonly string[] = PREFERENCE_FIELDS;
  let ids: string[] = [];
  let warnings: string[] = [];

  if (options.exportType === "full_trajectories") {
    const sel = selectTrajectoriesForExport(db, options);
    records = sel.selected.map(trajectoryToRecord);
    fields = TRAJECTORY_FIELDS;
    ids = sel.selected.map((t) => t.id);
    warnings = sel.warnings;
  } else if (options.exportType === "metadata_only") {
    const sel = selectPairsForExport(db, options);
    records = sel.selected.map(pairToMetadataRecord);
    fields = METADATA_ONLY_FIELDS;
    ids = sel.selected.map((p) => p.sampleId);
    warnings = sel.warnings;
  } else {
    const sel = selectPairsForExport(db, options);
    records = sel.selected.map(pairToPreferenceRecord);
    fields = PREFERENCE_FIELDS;
    ids = sel.selected.map((p) => p.sampleId);
    warnings = sel.warnings;
  }

  const serialized = serializeRecords(records, fields, options.format);
  const digest = sha256(serialized.content);
  const determinismKey = computeDeterminismKey(options, ids);
  const exportedAt = nowIso();
  const exportId = newId("exp");
  const filenamePrefix = options.exportType.replace(/_/g, "-");
  const filename = `author-lab-${filenamePrefix}-${determinismKey.slice(0, 8)}.${serialized.ext}`;

  db.db
    .prepare(
      `INSERT INTO export_history (
        id, export_type, format, work_id, filename, sample_count,
        include_unconfirmed, include_weak_labels, sha256, determinism_key, exported_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      exportId,
      options.exportType,
      options.format,
      options.workId ?? null,
      filename,
      records.length,
      options.includeUnconfirmed ? 1 : 0,
      options.includeWeakLabels ? 1 : 0,
      digest,
      determinismKey,
      exportedAt
    );

  db.safeLog("info", "export.completed", {
    exportId,
    exportType: options.exportType,
    format: options.format,
    sampleCount: records.length,
  });

  return {
    exportId,
    filename,
    mimeType: serialized.mimeType,
    content: serialized.content,
    sampleCount: records.length,
    sha256: digest,
    determinismKey,
    exportedAt,
    warnings,
  };
}

export function listExportHistory(db: AuthorLabDb, workId?: string): ExportHistoryView[] {
  const rows = (
    workId
      ? db.db
          .prepare("SELECT * FROM export_history WHERE work_id = ? ORDER BY exported_at DESC")
          .all(workId)
      : db.db.prepare("SELECT * FROM export_history ORDER BY exported_at DESC").all()
  ) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.id),
    exportType: String(r.export_type) as ExportHistoryView["exportType"],
    format: String(r.format) as ExportHistoryView["format"],
    workId: r.work_id ? String(r.work_id) : null,
    filename: String(r.filename),
    sampleCount: Number(r.sample_count ?? 0),
    includeUnconfirmed: Boolean(r.include_unconfirmed),
    includeWeakLabels: Boolean(r.include_weak_labels),
    sha256: String(r.sha256),
    determinismKey: String(r.determinism_key),
    exportedAt: String(r.exported_at),
  }));
}
