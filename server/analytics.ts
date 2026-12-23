import {
  CHANGE_TYPE_LABELS,
  SOURCE_TYPE_LABELS,
  type AnalyticsSummary,
  type ChangeType,
  type EditEventView,
  type FeedbackEntryView,
  type OverviewStats,
  type PairFilter,
  type PreferencePairView,
  type TrajectoryFilter,
  type TrajectoryView,
  type VersionSourceType,
} from "../shared/types.ts";
import { isEligibleForDefaultPreferenceExport } from "./classifier.ts";
import type { AuthorLabDb } from "./db.ts";
import { normalizeDateUpperBound, safeJsonParse } from "./utils.ts";

export function mapPairRow(row: Record<string, unknown>): PreferencePairView {
  return {
    sampleId: String(row.sample_id),
    groupId: String(row.group_id),
    workId: String(row.work_id),
    workName: String(row.work_name),
    chapterId: String(row.chapter_id),
    chapterTitle: String(row.chapter_title),
    docPath: String(row.doc_path ?? ""),
    trajectoryId: row.trajectory_id ? String(row.trajectory_id) : null,
    sourceVersionId: row.source_version_id ? String(row.source_version_id) : null,
    targetVersionId: row.target_version_id ? String(row.target_version_id) : null,
    originKind: row.origin_kind === "live" ? "live" : "history",
    sourceType: String(row.source_type) as VersionSourceType,
    alignmentKind: String(row.alignment_kind) as PreferencePairView["alignmentKind"],
    alignmentConfidence: String(row.alignment_confidence) as PreferencePairView["alignmentConfidence"],
    changeType: String(row.change_type) as ChangeType,
    changeReasons: safeJsonParse<string[]>(String(row.change_reasons_json ?? "[]"), []),
    secondaryChangeTypes: safeJsonParse<ChangeType[]>(String(row.secondary_change_types_json ?? "[]"), []),
    contextBefore: String(row.context_before ?? ""),
    contextAfter: String(row.context_after ?? ""),
    originalText: String(row.original_text ?? ""),
    revisedText: String(row.revised_text ?? ""),
    finalText: String(row.final_text ?? ""),
    chosenText: String(row.chosen_text ?? ""),
    rejectedText: String(row.rejected_text ?? ""),
    preferenceLabel: String(row.preference_label) as PreferencePairView["preferenceLabel"],
    labelStrength: String(row.label_strength) as PreferencePairView["labelStrength"],
    authorConfirmed: Boolean(row.author_confirmed),
    trainingAllowed: Boolean(row.training_allowed),
    reviewStatus: String(row.review_status) as PreferencePairView["reviewStatus"],
    excluded: Boolean(row.excluded),
    excludeReason: String(row.exclude_reason ?? ""),
    superseded: Boolean(row.superseded),
    isDuplicate: Boolean(row.is_duplicate),
    duplicateOfSampleId: row.duplicate_of_sample_id ? String(row.duplicate_of_sample_id) : null,
    lengthDelta: Number(row.length_delta ?? 0),
    lengthRelation: String(row.length_relation ?? "equal") as PreferencePairView["lengthRelation"],
    provider: row.provider ? String(row.provider) : null,
    model: row.model ? String(row.model) : null,
    policy: row.policy ? String(row.policy) : null,
    feedbackTags: safeJsonParse<string[]>(String(row.feedback_tags_json ?? "[]"), []),
    feedbackNote: String(row.feedback_note ?? ""),
    reviewNote: String(row.review_note ?? ""),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function listPairs(
  db: AuthorLabDb,
  filter: PairFilter = {}
): { items: PreferencePairView[]; total: number } {
  const clauses: string[] = [];
  const args: Array<string | number> = [];

  if (filter.workId) {
    clauses.push("work_id = ?");
    args.push(filter.workId);
  }
  if (filter.chapterId) {
    clauses.push("chapter_id = ?");
    args.push(filter.chapterId);
  }
  if (filter.from) {
    clauses.push("created_at >= ?");
    args.push(filter.from);
  }
  if (filter.to) {
    clauses.push("created_at <= ?");
    args.push(normalizeDateUpperBound(filter.to));
  }
  if (filter.changeType) {
    clauses.push("change_type = ?");
    args.push(filter.changeType);
  }
  if (filter.sourceType) {
    clauses.push("source_type = ?");
    args.push(filter.sourceType);
  }
  if (filter.reviewStatus && filter.reviewStatus !== "all") {
    clauses.push("review_status = ?");
    args.push(filter.reviewStatus);
  }
  if (filter.confidence && filter.confidence !== "all") {
    clauses.push("alignment_confidence = ?");
    args.push(filter.confidence);
  }
  if (filter.trainingAllowed === true) {
    clauses.push("training_allowed = 1");
  } else if (filter.trainingAllowed === false) {
    clauses.push("training_allowed = 0");
  }
  if (filter.duplicateFilter === "only_duplicate") {
    clauses.push("is_duplicate = 1");
  } else if (filter.duplicateFilter === "exclude_duplicate") {
    clauses.push("is_duplicate = 0");
  }
  if (filter.lengthRelation && filter.lengthRelation !== "all") {
    clauses.push("length_relation = ?");
    args.push(filter.lengthRelation);
  }
  if (filter.feedbackFilter === "with_feedback") {
    clauses.push("(feedback_tags_json != '[]' OR feedback_note != '')");
  } else if (filter.feedbackFilter === "without_feedback") {
    clauses.push("(feedback_tags_json = '[]' AND feedback_note = '')");
  } else if (filter.feedbackFilter === "explicit") {
    clauses.push("label_strength = 'explicit'");
  } else if (filter.feedbackFilter === "implicit") {
    clauses.push("label_strength = 'implicit'");
  }
  if (filter.query && filter.query.trim()) {
    const q = `%${filter.query.trim()}%`;
    clauses.push(
      "(original_text LIKE ? OR revised_text LIKE ? OR final_text LIKE ? OR chapter_title LIKE ? OR review_note LIKE ?)"
    );
    args.push(q, q, q, q, q);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const countRow = db.db
    .prepare(`SELECT COUNT(*) AS c FROM preference_pairs ${where}`)
    .get(...args) as { c: number };

  const limit = Math.max(1, Math.min(200, filter.limit ?? 50));
  const offset = Math.max(0, filter.offset ?? 0);

  const rows = db.db
    .prepare(
      `SELECT * FROM preference_pairs ${where} ORDER BY created_at DESC, sample_id ASC LIMIT ? OFFSET ?`
    )
    .all(...args, limit, offset) as Array<Record<string, unknown>>;

  return {
    items: rows.map(mapPairRow),
    total: Number(countRow.c ?? 0),
  };
}

export function getPair(db: AuthorLabDb, sampleId: string): PreferencePairView | null {
  const row = db.db.prepare("SELECT * FROM preference_pairs WHERE sample_id = ?").get(sampleId) as
    | Record<string, unknown>
    | undefined;
  return row ? mapPairRow(row) : null;
}

export function listTrajectories(
  db: AuthorLabDb,
  filter: TrajectoryFilter = {}
): { items: TrajectoryView[]; total: number } {
  const clauses: string[] = [];
  const args: Array<string | number> = [];

  if (filter.workId) {
    clauses.push("work_id = ?");
    args.push(filter.workId);
  }
  if (filter.chapterId) {
    clauses.push("chapter_id = ?");
    args.push(filter.chapterId);
  }
  if (filter.lifecycleState && filter.lifecycleState !== "all") {
    clauses.push("lifecycle_state = ?");
    args.push(filter.lifecycleState);
  }
  if (filter.correlationStatus && filter.correlationStatus !== "all") {
    clauses.push("correlation_status = ?");
    args.push(filter.correlationStatus);
  }
  if (filter.query && filter.query.trim()) {
    const q = `%${filter.query.trim()}%`;
    clauses.push("(original_text LIKE ? OR proposed_text LIKE ? OR final_text LIKE ? OR chapter_title LIKE ?)");
    args.push(q, q, q, q);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const countRow = db.db
    .prepare(`SELECT COUNT(*) AS c FROM edit_trajectories ${where}`)
    .get(...args) as { c: number };

  const limit = Math.max(1, Math.min(200, filter.limit ?? 50));
  const offset = Math.max(0, filter.offset ?? 0);

  const rows = db.db
    .prepare(
      `SELECT * FROM edit_trajectories ${where} ORDER BY updated_at DESC, id ASC LIMIT ? OFFSET ?`
    )
    .all(...args, limit, offset) as Array<Record<string, unknown>>;

  return {
    items: rows.map((r) => hydrateTrajectory(db, r)),
    total: Number(countRow.c ?? 0),
  };
}

export function getTrajectory(db: AuthorLabDb, id: string): TrajectoryView | null {
  const row = db.db.prepare("SELECT * FROM edit_trajectories WHERE id = ?").get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? hydrateTrajectory(db, row) : null;
}

function hydrateTrajectory(db: AuthorLabDb, row: Record<string, unknown>): TrajectoryView {
  const id = String(row.id);
  const suggestionId = row.suggestion_id ? String(row.suggestion_id) : null;
  const eventRows = db.db
    .prepare("SELECT * FROM edit_events WHERE trajectory_id = ? ORDER BY created_at ASC, id ASC")
    .all(id) as Array<Record<string, unknown>>;
  const fbRows = (
    suggestionId
      ? db.db
          .prepare(
            "SELECT * FROM author_feedback WHERE trajectory_id = ? OR suggestion_id = ? ORDER BY created_at ASC"
          )
          .all(id, suggestionId)
      : db.db
          .prepare("SELECT * FROM author_feedback WHERE trajectory_id = ? ORDER BY created_at ASC")
          .all(id)
  ) as Array<Record<string, unknown>>;

  const events: EditEventView[] = eventRows.map((e) => ({
    id: String(e.id),
    trajectoryId: String(e.trajectory_id),
    eventType: String(e.event_type),
    sourceType: String(e.source_type) as VersionSourceType,
    stateBefore: e.state_before ? String(e.state_before) : null,
    stateAfter: String(e.state_after),
    beforeText: String(e.before_text ?? ""),
    afterText: String(e.after_text ?? ""),
    fromOffset: e.from_offset === null ? null : Number(e.from_offset),
    toOffset: e.to_offset === null ? null : Number(e.to_offset),
    paragraphFrom: e.paragraph_from === null ? null : Number(e.paragraph_from),
    paragraphTo: e.paragraph_to === null ? null : Number(e.paragraph_to),
    reason: String(e.reason ?? ""),
    basis: String(e.basis ?? ""),
    confidence: String(e.confidence ?? "medium") as EditEventView["confidence"],
    createdAt: String(e.created_at),
  }));

  const feedback: FeedbackEntryView[] = fbRows.map((f) => ({
    id: String(f.id),
    suggestionId: String(f.suggestion_id),
    trajectoryId: f.trajectory_id ? String(f.trajectory_id) : null,
    sampleId: f.sample_id ? String(f.sample_id) : null,
    workId: String(f.work_id),
    chapterId: String(f.chapter_id),
    tags: safeJsonParse<string[]>(String(f.tags_json ?? "[]"), []),
    note: String(f.note ?? ""),
    createdAt: String(f.created_at),
  }));

  return {
    id,
    groupId: String(row.group_id),
    workId: String(row.work_id),
    workName: String(row.work_name),
    chapterId: String(row.chapter_id),
    chapterTitle: String(row.chapter_title),
    docPath: String(row.doc_path),
    suggestionId,
    conversationId: row.conversation_id ? String(row.conversation_id) : null,
    entryId: row.entry_id ? String(row.entry_id) : null,
    provider: row.provider ? String(row.provider) : null,
    model: row.model ? String(row.model) : null,
    policy: row.policy ? String(row.policy) : null,
    sourceType: String(row.source_type) as VersionSourceType,
    lifecycleState: String(row.lifecycle_state) as TrajectoryView["lifecycleState"],
    correlationStatus: String(row.correlation_status) as TrajectoryView["correlationStatus"],
    alignmentConfidence: String(row.alignment_confidence) as TrajectoryView["alignmentConfidence"],
    stabilizationBasis: String(row.stabilization_basis) as TrajectoryView["stabilizationBasis"],
    stabilizationConfidence: String(row.stabilization_confidence) as TrajectoryView["stabilizationConfidence"],
    fromOffset: row.from_offset === null ? null : Number(row.from_offset),
    toOffset: row.to_offset === null ? null : Number(row.to_offset),
    paragraphFrom: row.paragraph_from === null ? null : Number(row.paragraph_from),
    paragraphTo: row.paragraph_to === null ? null : Number(row.paragraph_to),
    contextBefore: String(row.context_before ?? ""),
    contextAfter: String(row.context_after ?? ""),
    originalText: String(row.original_text ?? ""),
    proposedText: String(row.proposed_text ?? ""),
    finalText: String(row.final_text ?? ""),
    changeType: String(row.change_type) as ChangeType,
    note: String(row.note ?? ""),
    startedAt: String(row.started_at),
    updatedAt: String(row.updated_at),
    events,
    feedback,
  };
}

export function computeAnalytics(
  db: AuthorLabDb,
  filter: { workId?: string; from?: string; to?: string } = {}
): AnalyticsSummary {
  const clauses: string[] = [];
  const args: string[] = [];
  if (filter.workId) {
    clauses.push("work_id = ?");
    args.push(filter.workId);
  }
  if (filter.from) {
    clauses.push("created_at >= ?");
    args.push(filter.from);
  }
  if (filter.to) {
    clauses.push("created_at <= ?");
    args.push(normalizeDateUpperBound(filter.to));
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";

  const pairRows = db.db
    .prepare(
      `SELECT work_id, work_name, chapter_id, chapter_title, source_type, change_type,
              length_relation, label_strength, author_confirmed, excluded, superseded,
              is_duplicate, alignment_confidence
       FROM preference_pairs ${where}`
    )
    .all(...args) as Array<{
    work_id: string;
    work_name: string;
    chapter_id: string;
    chapter_title: string;
    source_type: VersionSourceType;
    change_type: ChangeType;
    length_relation: "longer" | "shorter" | "equal";
    label_strength: string;
    author_confirmed: number;
    excluded: number;
    superseded: number;
    is_duplicate: number;
    alignment_confidence: string;
  }>;

  const active = pairRows.filter((r) => !r.superseded);
  const lengthDistribution = { longer: 0, shorter: 0, equal: 0 };
  const chapterMap = new Map<string, { workId: string; workName: string; chapterId: string; chapterTitle: string; count: number }>();
  const changeMap = new Map<ChangeType, number>();
  const sourceMap = new Map<VersionSourceType, number>();

  let aiCount = 0;
  let explicitCount = 0;
  let implicitCount = 0;
  let dupCount = 0;
  let lowConfCount = 0;
  let confirmedCount = 0;

  for (const r of active) {
    if (r.length_relation === "longer") lengthDistribution.longer += 1;
    else if (r.length_relation === "shorter") lengthDistribution.shorter += 1;
    else lengthDistribution.equal += 1;

    const ck = `${r.work_id}:${r.chapter_id}`;
    const existingCh = chapterMap.get(ck);
    if (existingCh) existingCh.count += 1;
    else {
      chapterMap.set(ck, {
        workId: r.work_id,
        workName: r.work_name,
        chapterId: r.chapter_id,
        chapterTitle: r.chapter_title,
        count: 1,
      });
    }

    changeMap.set(r.change_type, (changeMap.get(r.change_type) ?? 0) + 1);
    sourceMap.set(r.source_type, (sourceMap.get(r.source_type) ?? 0) + 1);

    if (r.source_type === "ai_assisted" || r.source_type === "ai_unconfirmed") aiCount += 1;
    if (r.label_strength === "explicit") explicitCount += 1;
    else if (r.label_strength === "implicit") implicitCount += 1;
    if (r.is_duplicate) dupCount += 1;
    if (r.alignment_confidence === "low") lowConfCount += 1;
    if (r.author_confirmed) confirmedCount += 1;
  }

  // Lifecycle outcomes from trajectories
  const tClauses: string[] = [];
  const tArgs: string[] = [];
  if (filter.workId) {
    tClauses.push("work_id = ?");
    tArgs.push(filter.workId);
  }
  const tWhere = tClauses.length > 0 ? `WHERE ${tClauses.join(" AND ")}` : "";
  const outcomeRows = db.db
    .prepare(`SELECT lifecycle_state, COUNT(*) AS c FROM edit_trajectories ${tWhere} GROUP BY lifecycle_state`)
    .all(...tArgs) as Array<{ lifecycle_state: string; c: number }>;
  const outcomeDistribution: Record<string, number> = {};
  for (const r of outcomeRows) {
    outcomeDistribution[r.lifecycle_state] = Number(r.c);
  }

  const denom = Math.max(active.length, 1);
  const aiRatio = active.length ? aiCount / denom : 0;
  const explicitRatio = active.length ? explicitCount / denom : 0;
  const implicitRatio = active.length ? implicitCount / denom : 0;
  const duplicateRate = active.length ? dupCount / denom : 0;
  const lowConfidenceRate = active.length ? lowConfCount / denom : 0;
  const confirmedRate = active.length ? confirmedCount / denom : 0;

  const chapterDistribution = [...chapterMap.values()].sort((a, b) => b.count - a.count);
  const changeTypeDistribution = [...changeMap.entries()]
    .map(([changeType, count]) => ({
      changeType,
      label: CHANGE_TYPE_LABELS[changeType] ?? changeType,
      count,
    }))
    .sort((a, b) => b.count - a.count);
  const sourceDistribution = [...sourceMap.entries()]
    .map(([sourceType, count]) => ({
      sourceType,
      label: SOURCE_TYPE_LABELS[sourceType] ?? sourceType,
      count,
    }))
    .sort((a, b) => b.count - a.count);

  const warnings: string[] = [];
  if (active.length >= 6) {
    if (lengthDistribution.shorter / denom >= 0.7) {
      warnings.push("长度偏差提醒：变短样本占比超过 70%，可能带来过度压缩倾向，建议抽查确认。");
    } else if (lengthDistribution.longer / denom >= 0.7) {
      warnings.push("长度偏差提醒：变长样本占比超过 70%，可能带来过度扩写倾向，建议抽查确认。");
    }
    if (chapterDistribution.length >= 2 && chapterDistribution[0]!.count / denom >= 0.65) {
      warnings.push(
        `章节集中提醒：超过 65% 的样本集中在「${chapterDistribution[0]!.chapterTitle}」，分布可能不够均衡。`
      );
    }
    if (implicitRatio >= 0.8) {
      warnings.push("隐式标签占比较高：超过 80% 样本尚未经过作者显式确认，默认不会进入训练导出。");
    }
    if (duplicateRate >= 0.2) {
      warnings.push(`重复率偏高：检测到 ${(duplicateRate * 100).toFixed(1)}% 的重复候选对，导出时默认去重。`);
    }
    if (lowConfidenceRate >= 0.25) {
      warnings.push(`低可信度比例偏高：${(lowConfidenceRate * 100).toFixed(1)}% 的对齐样本置信度较低，建议人工核对。`);
    }
    if (aiRatio >= 0.7) {
      warnings.push("AI 参与样本占比超过 70%，请谨防未确认 AI 建议污染偏好分布。");
    }
  }

  return {
    totalPairs: pairRows.length,
    activePairs: active.length,
    lengthDistribution,
    outcomeDistribution,
    chapterDistribution,
    changeTypeDistribution,
    sourceDistribution,
    aiParticipationRatio: aiRatio,
    explicitFeedbackRatio: explicitRatio,
    implicitOnlyRatio: implicitRatio,
    duplicateRate,
    lowConfidenceRate,
    confirmedRate,
    warnings,
  };
}

export function getOverview(db: AuthorLabDb, storageDir: string, workId?: string): OverviewStats {
  const settings = db.getSettings();
  const wClause = workId ? "WHERE work_id = ?" : "";
  const wArgs = workId ? [workId] : [];

  const documentsCount = Number(
    (db.db.prepare(`SELECT COUNT(*) AS c FROM source_documents ${wClause}`).get(...wArgs) as { c: number }).c
  );
  const versionsCount = Number(
    (db.db.prepare(`SELECT COUNT(*) AS c FROM document_versions ${wClause}`).get(...wArgs) as { c: number }).c
  );
  const rawEventsCount = Number(
    (db.db.prepare(`SELECT COUNT(*) AS c FROM edit_events ${wClause}`).get(...wArgs) as { c: number }).c
  );
  const trajectoriesCount = Number(
    (db.db.prepare(`SELECT COUNT(*) AS c FROM edit_trajectories ${wClause}`).get(...wArgs) as { c: number }).c
  );

  const pairRows = db.db
    .prepare(
      `SELECT work_id, work_name, chapter_id, review_status, author_confirmed, training_allowed,
              excluded, superseded, is_duplicate, source_type, chosen_text, rejected_text, preference_label
       FROM preference_pairs ${wClause}`
    )
    .all(...wArgs) as Array<Record<string, unknown>>;

  const workSet = new Set<string>(Object.keys(settings.works));
  const chapterSet = new Set<string>();
  const docWorks = db.db
    .prepare("SELECT DISTINCT work_id, work_name, chapter_id FROM source_documents")
    .all() as Array<{ work_id: string; work_name: string; chapter_id: string }>;
  const trajWorks = db.db
    .prepare("SELECT DISTINCT work_id, work_name, chapter_id FROM edit_trajectories")
    .all() as Array<{ work_id: string; work_name: string; chapter_id: string }>;

  const workMeta = new Map<string, { name: string; chapters: Set<string>; pairs: number; confirmed: number }>();
  const ensureWork = (id: string, name?: string) => {
    let entry = workMeta.get(id);
    if (!entry) {
      entry = { name: name || settings.works[id]?.workName || id, chapters: new Set(), pairs: 0, confirmed: 0 };
      workMeta.set(id, entry);
    } else if (name && entry.name === id) {
      entry.name = name;
    }
    return entry;
  };

  for (const [id, auth] of Object.entries(settings.works)) {
    ensureWork(id, auth.workName);
  }
  for (const d of docWorks) {
    workSet.add(d.work_id);
    if (!workId || d.work_id === workId) chapterSet.add(`${d.work_id}:${d.chapter_id}`);
    ensureWork(d.work_id, d.work_name).chapters.add(d.chapter_id);
  }
  for (const t of trajWorks) {
    workSet.add(t.work_id);
    if (!workId || t.work_id === workId) chapterSet.add(`${t.work_id}:${t.chapter_id}`);
    ensureWork(t.work_id, t.work_name).chapters.add(t.chapter_id);
  }

  let candidatePairsCount = 0;
  let confirmedPairsCount = 0;
  let needsReviewCount = 0;
  let excludedCount = 0;
  let duplicateCount = 0;
  let trainingEligibleCount = 0;

  for (const p of pairRows) {
    const wid = String(p.work_id);
    const cid = String(p.chapter_id);
    workSet.add(wid);
    chapterSet.add(`${wid}:${cid}`);
    const wm = ensureWork(wid, String(p.work_name));
    wm.chapters.add(cid);

    const superseded = Boolean(p.superseded);
    if (superseded) continue;
    candidatePairsCount += 1;
    wm.pairs += 1;

    const status = String(p.review_status);
    const authorConfirmed = Boolean(p.author_confirmed);
    const trainingAllowed = Boolean(p.training_allowed);
    const excluded = Boolean(p.excluded);
    const isDuplicate = Boolean(p.is_duplicate);

    if (authorConfirmed && status === "confirmed") {
      confirmedPairsCount += 1;
      wm.confirmed += 1;
    }
    if (status === "needs_review") needsReviewCount += 1;
    if (excluded) excludedCount += 1;
    if (isDuplicate) duplicateCount += 1;

    if (
      isEligibleForDefaultPreferenceExport({
        reviewStatus: status,
        authorConfirmed,
        trainingAllowed,
        excluded,
        isDuplicate,
        superseded,
        sourceType: String(p.source_type),
        chosenText: String(p.chosen_text ?? ""),
        rejectedText: String(p.rejected_text ?? ""),
        preferenceLabel: String(p.preference_label ?? ""),
      })
    ) {
      trainingEligibleCount += 1;
    }
  }

  const works = [...workMeta.entries()]
    .map(([id, m]) => {
      const auth = settings.works[id];
      return {
        workId: id,
        workName: auth?.workName || m.name,
        chaptersCount: m.chapters.size,
        pairsCount: m.pairs,
        confirmedCount: m.confirmed,
        allowHistoryImport: auth?.allowHistoryImport ?? false,
        allowLiveCapture: auth?.allowLiveCapture ?? false,
        allowTraining: auth?.allowTraining ?? false,
      };
    })
    .sort((a, b) => a.workName.localeCompare(b.workName, "zh-CN"));

  return {
    worksCount: workId ? (works.some((w) => w.workId === workId) ? 1 : 0) : workSet.size,
    chaptersCount: chapterSet.size,
    documentsCount,
    versionsCount,
    rawEventsCount,
    trajectoriesCount,
    candidatePairsCount,
    confirmedPairsCount,
    needsReviewCount,
    excludedCount,
    duplicateCount,
    trainingEligibleCount,
    storageDir,
    storageAvailable: true,
    settings,
    works,
    analytics: computeAnalytics(db, { workId }),
  };
}
