import type {
  AlignmentKind,
  ChangeGroup,
  ConfidenceLevel,
  LabelStrength,
  PluginHostEvent,
  PreferenceLabel,
  StabilizationBasis,
  TrajectoryState,
  VersionSourceType,
} from "../shared/types.ts";
import { classifyChange } from "./classifier.ts";
import { computeLineageGroupId, computePairFingerprint, runDeduplication } from "./dedup.ts";
import type { AuthorLabDb } from "./db.ts";
import {
  clampContext,
  computeCharDiffRange,
  deterministicId,
  findAllOccurrences,
  lengthRelation,
  newId,
  nowIso,
  rangesOverlap,
  slugifyId,
  textSimilarity,
} from "./utils.ts";

interface TrajectoryRow {
  id: string;
  group_id: string;
  work_id: string;
  work_name: string;
  chapter_id: string;
  chapter_title: string;
  doc_path: string;
  suggestion_id: string | null;
  conversation_id: string | null;
  entry_id: string | null;
  provider: string | null;
  model: string | null;
  policy: string | null;
  document_version: string | null;
  base_hash: string | null;
  source_type: VersionSourceType;
  lifecycle_state: TrajectoryState;
  correlation_status: "correlated" | "needs_review" | "ambiguous" | "standalone";
  alignment_confidence: ConfidenceLevel;
  stabilization_basis: StabilizationBasis;
  stabilization_confidence: ConfidenceLevel;
  from_offset: number | null;
  to_offset: number | null;
  paragraph_from: number | null;
  paragraph_to: number | null;
  context_before: string;
  context_after: string;
  original_text: string;
  proposed_text: string;
  final_text: string;
  change_type: string;
  note: string;
  started_at: string;
  updated_at: string;
}

export interface HandleEventResult {
  handled: boolean;
  reason: string;
  trajectoryIds: string[];
}

function chapterFromPath(path: string): { chapterId: string; chapterTitle: string } {
  const base = path.split("/").pop() || path;
  const title = base.replace(/\.[^.]+$/, "") || "未命名章节";
  return { chapterId: slugifyId(path, "ch"), chapterTitle: title };
}

function normalizeChanges(priorText: string, text: string, changes: ChangeGroup[]): Array<{
  from: number;
  to: number;
  inserted: string;
  deleted: string;
}> {
  if (Array.isArray(changes) && changes.length > 0) {
    return changes.map((c) => {
      const from = Number.isFinite(c.from) ? Math.max(0, c.from) : 0;
      const to = Number.isFinite(c.to) ? Math.max(from, c.to) : from;
      const inserted = typeof c.inserted === "string" ? c.inserted : text.slice(from, to);
      const deleted = typeof c.deleted === "string" ? c.deleted : "";
      return { from, to, inserted, deleted };
    });
  }
  if (priorText === text) return [];
  const d = computeCharDiffRange(priorText, text);
  return [
    {
      from: d.prefixLen,
      to: d.newEnd,
      deleted: d.deleted,
      inserted: d.inserted,
    },
  ];
}

function disambiguateAnchor(
  text: string,
  target: string,
  contextBefore: string,
  contextAfter: string,
  expectedOffset: number | null
): { status: "unique" | "ambiguous" | "missing"; start: number; end: number } {
  if (!target) return { status: "missing", start: -1, end: -1 };
  const hits = findAllOccurrences(text, target);
  if (hits.length === 0) return { status: "missing", start: -1, end: -1 };
  if (hits.length === 1) return { status: "unique", start: hits[0]!, end: hits[0]! + target.length };

  // Multiple identical occurrences: score context anchors!
  const beforeTail = contextBefore.slice(-24);
  const afterHead = contextAfter.slice(0, 24);
  const scored = hits.map((pos) => {
    let score = 0;
    const actualBefore = text.slice(Math.max(0, pos - Math.max(beforeTail.length, 24)), pos);
    const actualAfter = text.slice(pos + target.length, pos + target.length + Math.max(afterHead.length, 24));
    if (beforeTail && actualBefore.endsWith(beforeTail)) score += 3;
    else if (beforeTail && textSimilarity(actualBefore, beforeTail) >= 0.7) score += 2;
    if (afterHead && actualAfter.startsWith(afterHead)) score += 3;
    else if (afterHead && textSimilarity(actualAfter, afterHead) >= 0.7) score += 2;
    if (expectedOffset !== null && Math.abs(pos - expectedOffset) <= 2) score += 1;
    return { pos, score };
  });
  scored.sort((a, b) => b.score - a.score);
  const top = scored[0]!;
  const runnerUp = scored[1]!;

  // Only treat as uniquely resolved if anchor evidence clearly separates top from runner-up
  if (top.score >= 3 && top.score - runnerUp.score >= 2) {
    return { status: "unique", start: top.pos, end: top.pos + target.length };
  }
  return { status: "ambiguous", start: top.pos, end: top.pos + target.length };
}

export class TrajectoryEngine {
  private readonly db: AuthorLabDb;

  constructor(db: AuthorLabDb) {
    this.db = db;
  }

  private isCaptureAllowed(workId: string): { allowed: boolean; reason: string } {
    const settings = this.db.getSettings();
    if (!settings.captureEnabled) {
      return { allowed: false, reason: "capture_disabled" };
    }
    if (settings.paused) {
      return { allowed: false, reason: "capture_paused" };
    }
    const workAuth = settings.works[workId];
    if (!workAuth || !workAuth.allowLiveCapture) {
      return { allowed: false, reason: "work_live_capture_unauthorized" };
    }
    return { allowed: true, reason: "ok" };
  }

  handleEvent(event: PluginHostEvent): HandleEventResult {
    const gate = this.isCaptureAllowed(event.projectId);
    if (!gate.allowed) {
      return { handled: false, reason: gate.reason, trajectoryIds: [] };
    }

    switch (event.type) {
      case "suggestion.proposed":
        return this.onSuggestionProposed(event);
      case "suggestion.decided":
        return this.onSuggestionDecided(event);
      case "suggestion.feedback":
        return this.onSuggestionFeedback(event);
      case "document.saved":
        return this.onDocumentSaved(event);
      case "document.switched":
        return this.onDocumentSwitched(event);
      case "document.checkpoint":
        return this.onDocumentCheckpoint(event);
      case "document.restored":
        return this.onDocumentRestored(event);
      default:
        return { handled: false, reason: "unknown_event", trajectoryIds: [] };
    }
  }

  private getWorkName(workId: string): string {
    return this.db.getSettings().works[workId]?.workName || workId;
  }

  private insertEvent(input: {
    trajectoryId: string;
    workId: string;
    chapterId: string;
    eventType: string;
    sourceType: VersionSourceType;
    stateBefore: string | null;
    stateAfter: string;
    beforeText: string;
    afterText: string;
    fromOffset: number | null;
    toOffset: number | null;
    paragraphFrom: number | null;
    paragraphTo: number | null;
    reason: string;
    basis: string;
    confidence: ConfidenceLevel;
    contentHash?: string | null;
    createdAt: string;
  }): void {
    this.db.db
      .prepare(
        `INSERT INTO edit_events (
          id, trajectory_id, work_id, chapter_id, event_type, source_type,
          state_before, state_after, before_text, after_text,
          from_offset, to_offset, paragraph_from, paragraph_to,
          reason, basis, confidence, content_hash, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        newId("evt"),
        input.trajectoryId,
        input.workId,
        input.chapterId,
        input.eventType,
        input.sourceType,
        input.stateBefore,
        input.stateAfter,
        input.beforeText,
        input.afterText,
        input.fromOffset,
        input.toOffset,
        input.paragraphFrom,
        input.paragraphTo,
        input.reason,
        input.basis,
        input.confidence,
        input.contentHash ?? null,
        input.createdAt
      );
  }

  private supersedePairsForTrajectory(trajectoryId: string, reason: string, at: string): void {
    this.db.db
      .prepare(
        `UPDATE preference_pairs
         SET superseded = 1,
             training_allowed = 0,
             review_status = CASE WHEN review_status = 'excluded' THEN 'excluded' ELSE 'superseded' END,
             exclude_reason = CASE WHEN exclude_reason = '' THEN ? ELSE exclude_reason END,
             updated_at = ?
         WHERE trajectory_id = ? AND superseded = 0`
      )
      .run(reason, at, trajectoryId);
  }

  private upsertCandidatePair(input: {
    traj: TrajectoryRow;
    sourceType: VersionSourceType;
    alignmentKind: AlignmentKind;
    alignmentConfidence: ConfidenceLevel;
    originalText: string;
    revisedText: string;
    finalText: string;
    chosenText: string;
    rejectedText: string;
    preferenceLabel: PreferenceLabel;
    labelStrength: LabelStrength;
    reviewStatus: "pending" | "needs_review";
    at: string;
    stageTag: string;
  }): string {
    const cls = classifyChange({
      originalText: input.originalText,
      revisedText: input.finalText || input.revisedText,
      alignmentKind: input.alignmentKind,
    });
    const lr = lengthRelation(input.originalText, input.finalText || input.revisedText);
    const sampleId = deterministicId("smp", [
      input.traj.work_id,
      input.traj.chapter_id,
      input.traj.id,
      input.stageTag,
      input.chosenText,
      input.rejectedText,
    ]);
    const fp = computePairFingerprint(
      input.traj.work_id,
      input.originalText,
      input.finalText || input.revisedText
    );

    // Carry forward any suggestion feedback linked to this trajectory
    const fbRows = this.db.db
      .prepare("SELECT tags_json, note FROM author_feedback WHERE trajectory_id = ? OR suggestion_id = ?")
      .all(input.traj.id, input.traj.suggestion_id ?? "__none__") as Array<{ tags_json: string; note: string }>;
    const tagSet = new Set<string>();
    const notes: string[] = [];
    for (const r of fbRows) {
      try {
        const parsed = JSON.parse(r.tags_json) as unknown;
        if (Array.isArray(parsed)) {
          for (const t of parsed) {
            if (typeof t === "string" && t.trim()) tagSet.add(t.trim());
          }
        }
      } catch {
        // ignore bad stored json
      }
      if (r.note && r.note.trim()) notes.push(r.note.trim());
    }

    this.db.db
      .prepare(
        `INSERT INTO preference_pairs (
          sample_id, group_id, work_id, work_name, chapter_id, chapter_title, doc_path,
          trajectory_id, source_version_id, target_version_id, origin_kind, source_type,
          alignment_kind, alignment_confidence, change_type, change_reasons_json, secondary_change_types_json,
          context_before, context_after, original_text, revised_text, final_text,
          chosen_text, rejected_text, preference_label, label_strength,
          author_confirmed, training_allowed, review_status, excluded, exclude_reason,
          superseded, is_duplicate, duplicate_of_sample_id, dedup_fingerprint,
          length_delta, length_relation, provider, model, policy,
          feedback_tags_json, feedback_note, review_note, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'live', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, 0, '', 0, 0, NULL, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)
        ON CONFLICT(sample_id) DO UPDATE SET
          superseded = 0,
          review_status = excluded.review_status,
          chosen_text = excluded.chosen_text,
          rejected_text = excluded.rejected_text,
          preference_label = excluded.preference_label,
          label_strength = excluded.label_strength,
          feedback_tags_json = excluded.feedback_tags_json,
          feedback_note = excluded.feedback_note,
          updated_at = excluded.updated_at`
      )
      .run(
        sampleId,
        input.traj.group_id,
        input.traj.work_id,
        input.traj.work_name,
        input.traj.chapter_id,
        input.traj.chapter_title,
        input.traj.doc_path,
        input.traj.id,
        input.sourceType,
        input.alignmentKind,
        input.alignmentConfidence,
        cls.changeType,
        JSON.stringify(cls.reasons),
        JSON.stringify(cls.secondaryTypes),
        input.traj.context_before,
        input.traj.context_after,
        input.originalText,
        input.revisedText,
        input.finalText,
        input.chosenText,
        input.rejectedText,
        input.preferenceLabel,
        input.labelStrength,
        input.reviewStatus,
        fp,
        lr.delta,
        lr.relation,
        input.traj.provider,
        input.traj.model,
        input.traj.policy,
        JSON.stringify([...tagSet]),
        notes.join(" / "),
        input.at,
        input.at
      );

    runDeduplication(this.db, input.traj.work_id);
    return sampleId;
  }

  private onSuggestionProposed(event: Extract<PluginHostEvent, { type: "suggestion.proposed" }>): HandleEventResult {
    const at = nowIso(event.at);
    const workName = this.getWorkName(event.projectId);
    const { chapterId, chapterTitle } = chapterFromPath(event.path);
    const ids: string[] = [];

    this.db.transaction(() => {
      for (const r of event.reviews) {
        const trajId = deterministicId("trj", [event.projectId, event.path, r.id]);
        const groupId = computeLineageGroupId(event.projectId, chapterId, r.original || r.replacement);
        const cls = classifyChange({
          originalText: r.original,
          revisedText: r.replacement,
          alignmentKind: "live_suggestion",
        });

        this.db.db
          .prepare(
            `INSERT INTO edit_trajectories (
              id, group_id, work_id, work_name, chapter_id, chapter_title, doc_path,
              suggestion_id, conversation_id, entry_id, provider, model, policy,
              document_version, base_hash, source_type, lifecycle_state,
              correlation_status, alignment_confidence, stabilization_basis, stabilization_confidence,
              from_offset, to_offset, paragraph_from, paragraph_to,
              context_before, context_after, original_text, proposed_text, final_text,
              change_type, note, started_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ai_unconfirmed', 'proposed',
                      'correlated', 'high', 'none', 'low', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at`
          )
          .run(
            trajId,
            groupId,
            event.projectId,
            workName,
            chapterId,
            chapterTitle,
            event.path,
            r.id,
            event.conversationId,
            event.entryId,
            event.provider,
            event.model ?? null,
            event.policy,
            event.documentVersion,
            event.baseHash,
            r.from,
            r.to,
            r.paragraphFrom,
            r.paragraphTo,
            r.contextBefore ?? "",
            r.contextAfter ?? "",
            r.original,
            r.replacement,
            r.original,
            cls.changeType,
            r.note ?? "",
            at,
            at
          );

        this.insertEvent({
          trajectoryId: trajId,
          workId: event.projectId,
          chapterId,
          eventType: "proposed",
          sourceType: "ai_unconfirmed",
          stateBefore: null,
          stateAfter: "proposed",
          beforeText: r.original,
          afterText: r.replacement,
          fromOffset: r.from,
          toOffset: r.to,
          paragraphFrom: r.paragraphFrom,
          paragraphTo: r.paragraphTo,
          reason: event.policy,
          basis: "suggestion.proposed",
          confidence: "high",
          contentHash: event.baseHash,
          createdAt: at,
        });

        ids.push(trajId);
      }
    });

    this.db.safeLog("info", "trajectory.proposed", { workId: event.projectId, count: ids.length });
    return { handled: true, reason: "proposed_recorded", trajectoryIds: ids };
  }

  private onSuggestionDecided(event: Extract<PluginHostEvent, { type: "suggestion.decided" }>): HandleEventResult {
    const at = nowIso(event.at);
    const traj = this.db.db
      .prepare("SELECT * FROM edit_trajectories WHERE work_id = ? AND suggestion_id = ? ORDER BY updated_at DESC LIMIT 1")
      .get(event.projectId, event.suggestionId) as TrajectoryRow | undefined;

    if (!traj) {
      return { handled: false, reason: "trajectory_not_found", trajectoryIds: [] };
    }

    const prevState = traj.lifecycle_state;
    let nextState: TrajectoryState = prevState;
    let nextSourceType: VersionSourceType = traj.source_type;
    let nextFinalText = traj.final_text;
    let nextCorrelation = traj.correlation_status;
    let nextConfidence: ConfidenceLevel = traj.alignment_confidence;

    this.db.transaction(() => {
      if (event.decision === "accepted") {
        nextState = "accepted_preserved";
        nextSourceType = "ai_assisted";
        nextFinalText = event.afterText ?? traj.proposed_text;
        const newEnd =
          event.to !== undefined
            ? event.to
            : traj.from_offset !== null
              ? traj.from_offset + nextFinalText.length
              : null;

        this.db.db
          .prepare(
            `UPDATE edit_trajectories
             SET lifecycle_state = ?, source_type = ?, final_text = ?,
                 from_offset = COALESCE(?, from_offset), to_offset = ?,
                 paragraph_from = COALESCE(?, paragraph_from), paragraph_to = COALESCE(?, paragraph_to),
                 updated_at = ?
             WHERE id = ?`
          )
          .run(
            nextState,
            nextSourceType,
            nextFinalText,
            event.from ?? null,
            newEnd,
            event.paragraphFrom ?? null,
            event.paragraphTo ?? null,
            at,
            traj.id
          );

        this.supersedePairsForTrajectory(traj.id, "superseded_by_accept", at);
        const refreshed = this.getTrajectoryRow(traj.id)!;
        this.upsertCandidatePair({
          traj: refreshed,
          sourceType: "ai_assisted",
          alignmentKind: "live_suggestion",
          alignmentConfidence: refreshed.correlation_status === "ambiguous" ? "low" : "high",
          originalText: refreshed.original_text,
          revisedText: refreshed.proposed_text,
          finalText: nextFinalText,
          // Anti-bias guard: unconfirmed AI accept does NOT auto-confirm or allow training!
          chosenText: nextFinalText,
          rejectedText: refreshed.original_text,
          preferenceLabel: refreshed.correlation_status === "ambiguous" ? "undecided" : "revised_better",
          labelStrength: "implicit",
          reviewStatus: refreshed.correlation_status === "ambiguous" ? "needs_review" : "pending",
          at,
          stageTag: "accepted_preserved",
        });
      } else if (event.decision === "rejected") {
        nextState = "rejected_original_preserved";
        nextSourceType = "author_original";
        nextFinalText = event.afterText ?? traj.original_text;

        this.db.db
          .prepare(
            `UPDATE edit_trajectories
             SET lifecycle_state = ?, source_type = ?, final_text = ?, note = CASE WHEN ? != '' THEN ? ELSE note END, updated_at = ?
             WHERE id = ?`
          )
          .run(nextState, nextSourceType, nextFinalText, event.reason ?? "", event.reason ?? "", at, traj.id);

        this.supersedePairsForTrajectory(traj.id, "superseded_by_reject", at);
        const refreshed = this.getTrajectoryRow(traj.id)!;
        this.upsertCandidatePair({
          traj: refreshed,
          sourceType: "author_original",
          alignmentKind: "live_suggestion",
          alignmentConfidence: refreshed.correlation_status === "ambiguous" ? "low" : "high",
          originalText: refreshed.original_text,
          revisedText: refreshed.proposed_text,
          finalText: nextFinalText,
          chosenText: refreshed.original_text,
          rejectedText: refreshed.proposed_text,
          preferenceLabel: refreshed.correlation_status === "ambiguous" ? "undecided" : "original_better",
          labelStrength: "implicit",
          reviewStatus: refreshed.correlation_status === "ambiguous" ? "needs_review" : "pending",
          at,
          stageTag: "rejected_original_preserved",
        });
      } else if (event.decision === "undone") {
        nextState = "accepted_undone";
        nextSourceType = "author_original";
        nextFinalText = event.afterText ?? traj.original_text;

        this.db.db
          .prepare(
            `UPDATE edit_trajectories
             SET lifecycle_state = ?, source_type = ?, final_text = ?, updated_at = ?
             WHERE id = ?`
          )
          .run(nextState, nextSourceType, nextFinalText, at, traj.id);

        // Invalidate previous accepted candidate pair so undo never double counts!
        this.supersedePairsForTrajectory(traj.id, "invalidated_by_undo", at);
      } else if (event.decision === "redone") {
        nextState = "accepted_preserved";
        nextSourceType = "ai_assisted";
        nextFinalText = event.afterText ?? traj.proposed_text;

        this.db.db
          .prepare(
            `UPDATE edit_trajectories
             SET lifecycle_state = ?, source_type = ?, final_text = ?, updated_at = ?
             WHERE id = ?`
          )
          .run(nextState, nextSourceType, nextFinalText, at, traj.id);

        this.supersedePairsForTrajectory(traj.id, "superseded_by_redo", at);
        const refreshed = this.getTrajectoryRow(traj.id)!;
        this.upsertCandidatePair({
          traj: refreshed,
          sourceType: "ai_assisted",
          alignmentKind: "live_suggestion",
          alignmentConfidence: "high",
          originalText: refreshed.original_text,
          revisedText: refreshed.proposed_text,
          finalText: nextFinalText,
          chosenText: nextFinalText,
          rejectedText: refreshed.original_text,
          preferenceLabel: "revised_better",
          labelStrength: "implicit",
          reviewStatus: "pending",
          at,
          stageTag: "accepted_redone",
        });
      } else if (event.decision === "conflict" || event.decision === "invalid") {
        nextState = "conflict_or_invalid";
        nextCorrelation = "needs_review";
        nextConfidence = "low";

        this.db.db
          .prepare(
            `UPDATE edit_trajectories
             SET lifecycle_state = ?, correlation_status = ?, alignment_confidence = ?,
                 note = CASE WHEN ? != '' THEN ? ELSE note END, updated_at = ?
             WHERE id = ?`
          )
          .run(nextState, nextCorrelation, nextConfidence, event.reason ?? "", event.reason ?? "", at, traj.id);

        this.supersedePairsForTrajectory(traj.id, `invalidated_by_${event.decision}`, at);
      } else if (event.decision === "dismissed") {
        if (prevState !== "conflict_or_invalid") {
          nextState = "rejected_original_preserved";
        }
        this.db.db
          .prepare(
            `UPDATE edit_trajectories
             SET lifecycle_state = ?, note = CASE WHEN note = '' THEN ? ELSE note END, updated_at = ?
             WHERE id = ?`
          )
          .run(nextState, event.reason ?? "dismissed", at, traj.id);
      }

      this.insertEvent({
        trajectoryId: traj.id,
        workId: event.projectId,
        chapterId: traj.chapter_id,
        eventType: event.decision,
        sourceType: nextSourceType,
        stateBefore: prevState,
        stateAfter: nextState,
        beforeText: event.beforeText ?? traj.final_text,
        afterText: event.afterText ?? nextFinalText,
        fromOffset: event.from ?? traj.from_offset,
        toOffset: event.to ?? traj.to_offset,
        paragraphFrom: event.paragraphFrom ?? traj.paragraph_from,
        paragraphTo: event.paragraphTo ?? traj.paragraph_to,
        reason: event.reason ?? "",
        basis: "suggestion.decided",
        confidence: nextConfidence,
        contentHash: event.hash ?? null,
        createdAt: at,
      });
    });

    this.db.safeLog("info", "trajectory.decided", { workId: event.projectId, decision: event.decision });
    return { handled: true, reason: `decided_${event.decision}`, trajectoryIds: [traj.id] };
  }

  private onSuggestionFeedback(event: Extract<PluginHostEvent, { type: "suggestion.feedback" }>): HandleEventResult {
    const at = nowIso(event.at);
    const traj = this.db.db
      .prepare("SELECT * FROM edit_trajectories WHERE work_id = ? AND suggestion_id = ? ORDER BY updated_at DESC LIMIT 1")
      .get(event.projectId, event.suggestionId) as TrajectoryRow | undefined;

    const { chapterId } = chapterFromPath(event.path);
    const pairRow = traj
      ? (this.db.db
          .prepare(
            "SELECT sample_id FROM preference_pairs WHERE trajectory_id = ? AND superseded = 0 ORDER BY updated_at DESC LIMIT 1"
          )
          .get(traj.id) as { sample_id: string } | undefined)
      : undefined;

    const tags = Array.isArray(event.tags) ? event.tags.map((t) => t.trim()).filter(Boolean) : [];
    const note = typeof event.note === "string" ? event.note.trim() : "";

    this.db.transaction(() => {
      this.db.db
        .prepare(
          `INSERT INTO author_feedback (id, suggestion_id, trajectory_id, sample_id, work_id, chapter_id, tags_json, note, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          newId("fb"),
          event.suggestionId,
          traj?.id ?? null,
          pairRow?.sample_id ?? null,
          event.projectId,
          traj?.chapter_id ?? chapterId,
          JSON.stringify(tags),
          note,
          at
        );

      if (pairRow) {
        const existing = this.db.db
          .prepare("SELECT feedback_tags_json, feedback_note FROM preference_pairs WHERE sample_id = ?")
          .get(pairRow.sample_id) as { feedback_tags_json: string; feedback_note: string } | undefined;
        let mergedTags = tags;
        if (existing) {
          try {
            const prev = JSON.parse(existing.feedback_tags_json) as unknown;
            if (Array.isArray(prev)) {
              mergedTags = [...new Set([...prev.filter((x): x is string => typeof x === "string"), ...tags])];
            }
          } catch {
            // ignore
          }
        }
        const mergedNote = existing?.feedback_note ? (note ? `${existing.feedback_note} / ${note}` : existing.feedback_note) : note;
        this.db.db
          .prepare("UPDATE preference_pairs SET feedback_tags_json = ?, feedback_note = ?, updated_at = ? WHERE sample_id = ?")
          .run(JSON.stringify(mergedTags), mergedNote, at, pairRow.sample_id);
      }

      if (traj) {
        this.insertEvent({
          trajectoryId: traj.id,
          workId: event.projectId,
          chapterId: traj.chapter_id,
          eventType: "feedback",
          sourceType: "author_revision",
          stateBefore: traj.lifecycle_state,
          stateAfter: traj.lifecycle_state,
          beforeText: "",
          afterText: "",
          fromOffset: traj.from_offset,
          toOffset: traj.to_offset,
          paragraphFrom: traj.paragraph_from,
          paragraphTo: traj.paragraph_to,
          reason: tags.join(","),
          basis: "suggestion.feedback",
          confidence: "high",
          createdAt: at,
        });
      }
    });

    this.db.safeLog("info", "trajectory.feedback", { workId: event.projectId, tagCount: tags.length });
    return { handled: true, reason: "feedback_recorded", trajectoryIds: traj ? [traj.id] : [] };
  }

  private onDocumentSaved(event: Extract<PluginHostEvent, { type: "document.saved" }>): HandleEventResult {
    const at = nowIso(event.at);
    const changes = normalizeChanges(event.priorText, event.text, event.changes);
    if (changes.length === 0 && event.priorHash === event.hash) {
      return { handled: false, reason: "no_content_change", trajectoryIds: [] };
    }

    const workName = this.getWorkName(event.projectId);
    const { chapterId, chapterTitle } = chapterFromPath(event.path);
    const touchedIds: string[] = [];

    const openTrajs = this.db.db
      .prepare(
        `SELECT * FROM edit_trajectories
         WHERE work_id = ? AND doc_path = ?
           AND lifecycle_state IN ('proposed', 'accepted_preserved', 'accepted_author_edited', 'rejected_original_preserved', 'rejected_author_rewritten')
         ORDER BY COALESCE(from_offset, 0) ASC, started_at ASC`
      )
      .all(event.projectId, event.path) as unknown as TrajectoryRow[];

    const matchedChangeIndices = new Set<number>();

    this.db.transaction(() => {
      for (const traj of openTrajs) {
        const expectedText =
          traj.lifecycle_state === "accepted_preserved" || traj.lifecycle_state === "accepted_author_edited"
            ? traj.final_text || traj.proposed_text
            : traj.final_text || traj.original_text;

        const origStart = traj.from_offset;
        const origEnd = traj.to_offset !== null ? traj.to_offset : origStart !== null ? origStart + expectedText.length : null;

        let deltaBefore = 0;
        let overlapped = false;
        let overlapDeleted = "";
        let overlapInserted = "";
        let updatedFinal = expectedText;

        if (origStart !== null && origEnd !== null) {
          for (let ci = 0; ci < changes.length; ci += 1) {
            const ch = changes[ci]!;
            const oldChangeStart = ch.from - deltaBefore;
            const oldChangeEnd = oldChangeStart + ch.deleted.length;
            const shift = ch.inserted.length - ch.deleted.length;

            if (oldChangeEnd <= origStart) {
              deltaBefore += shift;
              continue;
            }
            if (rangesOverlap(oldChangeStart, oldChangeEnd, origStart, origEnd)) {
              overlapped = true;
              matchedChangeIndices.add(ci);
              overlapDeleted = ch.deleted;
              overlapInserted = ch.inserted;
              const newStart = Math.max(0, origStart + deltaBefore);
              const newSpanEnd = Math.min(event.text.length, Math.max(newStart, origEnd + deltaBefore + shift));
              updatedFinal = event.text.slice(newStart, newSpanEnd);
              deltaBefore += shift;
            }
          }
        }

        // First: try context anchor re-alignment if text drifted or duplicate sentence exists
        if (expectedText) {
          const anchor = disambiguateAnchor(
            event.text,
            expectedText,
            traj.context_before,
            traj.context_after,
            origStart !== null ? origStart + deltaBefore : null
          );

          if (!overlapped && anchor.status === "unique") {
            const shifted = origStart !== null && anchor.start !== origStart;
            const nextBasis: StabilizationBasis = "save";
            const nextConf: ConfidenceLevel = "high";
            this.db.db
              .prepare(
                `UPDATE edit_trajectories
                 SET from_offset = ?, to_offset = ?,
                     stabilization_basis = ?, stabilization_confidence = ?,
                     correlation_status = CASE WHEN correlation_status = 'standalone' THEN 'correlated' ELSE correlation_status END,
                     updated_at = ?
                 WHERE id = ?`
              )
              .run(anchor.start, anchor.end, nextBasis, nextConf, at, traj.id);
            if (shifted) {
              this.insertEvent({
                trajectoryId: traj.id,
                workId: event.projectId,
                chapterId: traj.chapter_id,
                eventType: "offset_shifted",
                sourceType: traj.source_type,
                stateBefore: traj.lifecycle_state,
                stateAfter: traj.lifecycle_state,
                beforeText: expectedText,
                afterText: expectedText,
                fromOffset: anchor.start,
                toOffset: anchor.end,
                paragraphFrom: traj.paragraph_from,
                paragraphTo: traj.paragraph_to,
                reason: `shifted_by_${anchor.start - (origStart ?? 0)}`,
                basis: "offset_shift_and_anchor",
                confidence: "high",
                contentHash: event.hash,
                createdAt: at,
              });
            }
            touchedIds.push(traj.id);
            continue;
          }

          if (!overlapped && anchor.status === "ambiguous") {
            this.db.db
              .prepare(
                `UPDATE edit_trajectories
                 SET correlation_status = 'needs_review',
                     alignment_confidence = 'low',
                     stabilization_basis = 'save',
                     stabilization_confidence = 'low',
                     note = CASE WHEN note = '' THEN '存在多处重复句且上下文锚点无法唯一区分，已标记待核对' ELSE note END,
                     updated_at = ?
                 WHERE id = ?`
              )
              .run(at, traj.id);
            this.db.db
              .prepare(
                `UPDATE preference_pairs
                 SET review_status = CASE WHEN review_status = 'confirmed' THEN 'confirmed' ELSE 'needs_review' END,
                     alignment_confidence = 'low',
                     updated_at = ?
                 WHERE trajectory_id = ? AND superseded = 0`
              )
              .run(at, traj.id);
            touchedIds.push(traj.id);
            continue;
          }
        }

        if (overlapped) {
          const prevState = traj.lifecycle_state;
          let nextState: TrajectoryState = prevState;
          let nextSource: VersionSourceType = traj.source_type;
          let eventType = "author_edited";

          if (prevState === "accepted_preserved" || prevState === "accepted_author_edited") {
            nextState = "accepted_author_edited";
            nextSource = "author_revision";
            eventType = "author_edited_after_accept";
          } else if (prevState === "rejected_original_preserved" || prevState === "rejected_author_rewritten") {
            nextState = "rejected_author_rewritten";
            nextSource = "author_revision";
            eventType = "author_rewritten_after_reject";
          } else if (prevState === "proposed") {
            nextState = "conflict_or_invalid";
            eventType = "conflict_by_edit";
          }

          const newFrom = origStart !== null ? Math.max(0, origStart + Math.max(0, deltaBefore - (overlapInserted.length - overlapDeleted.length))) : null;
          const newTo = newFrom !== null ? newFrom + updatedFinal.length : null;

          this.db.db
            .prepare(
              `UPDATE edit_trajectories
               SET lifecycle_state = ?, source_type = ?, final_text = ?,
                   from_offset = COALESCE(?, from_offset), to_offset = COALESCE(?, to_offset),
                   stabilization_basis = 'save', stabilization_confidence = 'medium',
                   updated_at = ?
               WHERE id = ?`
            )
            .run(nextState, nextSource, updatedFinal, newFrom, newTo, at, traj.id);

          this.insertEvent({
            trajectoryId: traj.id,
            workId: event.projectId,
            chapterId: traj.chapter_id,
            eventType,
            sourceType: nextSource,
            stateBefore: prevState,
            stateAfter: nextState,
            beforeText: overlapDeleted || expectedText,
            afterText: overlapInserted || updatedFinal,
            fromOffset: newFrom,
            toOffset: newTo,
            paragraphFrom: traj.paragraph_from,
            paragraphTo: traj.paragraph_to,
            reason: "overlapping_document_save",
            basis: "save",
            confidence: "medium",
            contentHash: event.hash,
            createdAt: at,
          });

          if (nextState === "accepted_author_edited" || nextState === "rejected_author_rewritten") {
            this.supersedePairsForTrajectory(traj.id, `superseded_by_${nextState}`, at);
            const refreshed = this.getTrajectoryRow(traj.id)!;
            const rejectedForPair =
              nextState === "rejected_author_rewritten" ? refreshed.proposed_text : refreshed.original_text;
            this.upsertCandidatePair({
              traj: refreshed,
              sourceType: "author_revision",
              alignmentKind: "live_author_edit",
              alignmentConfidence: "medium",
              originalText: refreshed.original_text,
              revisedText: refreshed.proposed_text,
              finalText: updatedFinal,
              chosenText: updatedFinal,
              rejectedText: rejectedForPair,
              preferenceLabel: "revised_better",
              labelStrength: "implicit",
              reviewStatus: "pending",
              at,
              stageTag: nextState,
            });
          } else if (nextState === "conflict_or_invalid") {
            this.supersedePairsForTrajectory(traj.id, "invalidated_by_conflict", at);
          }

          touchedIds.push(traj.id);
        } else {
          // No overlap on this save — stabilize with save basis
          this.db.db
            .prepare(
              `UPDATE edit_trajectories
               SET stabilization_basis = 'save',
                   stabilization_confidence = CASE WHEN correlation_status = 'needs_review' THEN 'low' ELSE 'medium' END,
                   updated_at = ?
               WHERE id = ?`
            )
            .run(at, traj.id);
        }
      }

      // Record unmatched changes as direct author edits
      for (let ci = 0; ci < changes.length; ci += 1) {
        if (matchedChangeIndices.has(ci)) continue;
        const ch = changes[ci]!;
        if (!ch.deleted && !ch.inserted) continue;
        const ctx = clampContext(event.text, ch.from, ch.to, 120);
        const trajId = deterministicId("trj", [
          event.projectId,
          event.path,
          event.hash,
          ci,
          ch.from,
          ch.inserted,
          ch.deleted,
        ]);
        const groupId = computeLineageGroupId(event.projectId, chapterId, ch.deleted || ch.inserted);
        const cls = classifyChange({
          originalText: ch.deleted,
          revisedText: ch.inserted,
          alignmentKind: "live_author_edit",
        });

        this.db.db
          .prepare(
            `INSERT OR IGNORE INTO edit_trajectories (
              id, group_id, work_id, work_name, chapter_id, chapter_title, doc_path,
              suggestion_id, conversation_id, entry_id, provider, model, policy,
              document_version, base_hash, source_type, lifecycle_state,
              correlation_status, alignment_confidence, stabilization_basis, stabilization_confidence,
              from_offset, to_offset, paragraph_from, paragraph_to,
              context_before, context_after, original_text, proposed_text, final_text,
              change_type, note, started_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, ?, ?, 'author_revision', 'author_direct_edit',
                      'standalone', 'high', 'save', 'medium', ?, ?, NULL, NULL, ?, ?, ?, '', ?, ?, '作者直接保存编辑', ?, ?)`
          )
          .run(
            trajId,
            groupId,
            event.projectId,
            workName,
            chapterId,
            chapterTitle,
            event.path,
            event.revisionIds.join(","),
            event.priorHash,
            ch.from,
            ch.to,
            ctx.before,
            ctx.after,
            ch.deleted,
            ch.inserted,
            cls.changeType,
            at,
            at
          );

        this.insertEvent({
          trajectoryId: trajId,
          workId: event.projectId,
          chapterId,
          eventType: "direct_save_edit",
          sourceType: "author_revision",
          stateBefore: null,
          stateAfter: "author_direct_edit",
          beforeText: ch.deleted,
          afterText: ch.inserted,
          fromOffset: ch.from,
          toOffset: ch.to,
          paragraphFrom: null,
          paragraphTo: null,
          reason: event.revisionIds.join(","),
          basis: "document.saved",
          confidence: "high",
          contentHash: event.hash,
          createdAt: at,
        });

        touchedIds.push(trajId);
      }
    });

    this.db.safeLog("info", "trajectory.saved", { workId: event.projectId, touched: touchedIds.length });
    return { handled: true, reason: "saved_processed", trajectoryIds: touchedIds };
  }

  private onDocumentSwitched(event: Extract<PluginHostEvent, { type: "document.switched" }>): HandleEventResult {
    if (!event.fromPath) {
      return { handled: false, reason: "no_previous_doc", trajectoryIds: [] };
    }
    const at = nowIso(event.at);
    const rows = this.db.db
      .prepare(
        `SELECT id FROM edit_trajectories
         WHERE work_id = ? AND doc_path = ? AND stabilization_basis IN ('none', 'save')`
      )
      .all(event.projectId, event.fromPath) as Array<{ id: string }>;

    if (rows.length > 0) {
      this.db.db
        .prepare(
          `UPDATE edit_trajectories
           SET stabilization_basis = 'chapter_switch',
               stabilization_confidence = CASE WHEN correlation_status = 'needs_review' THEN 'low' ELSE 'high' END,
               updated_at = ?
           WHERE work_id = ? AND doc_path = ? AND stabilization_basis IN ('none', 'save')`
        )
        .run(at, event.projectId, event.fromPath);
    }

    return {
      handled: true,
      reason: "chapter_switch_stabilized",
      trajectoryIds: rows.map((r) => r.id),
    };
  }

  private onDocumentCheckpoint(event: Extract<PluginHostEvent, { type: "document.checkpoint" }>): HandleEventResult {
    const at = nowIso(event.at);
    const confidence: ConfidenceLevel =
      event.reason === "chapter_complete" || event.reason === "chapter_switch"
        ? "high"
        : event.reason === "paragraph_leave" || event.reason === "manual"
          ? "medium"
          : "medium";

    const rows = this.db.db
      .prepare("SELECT id FROM edit_trajectories WHERE work_id = ? AND doc_path = ?")
      .all(event.projectId, event.path) as Array<{ id: string }>;

    if (rows.length > 0) {
      this.db.db
        .prepare(
          `UPDATE edit_trajectories
           SET stabilization_basis = ?,
               stabilization_confidence = CASE WHEN correlation_status = 'needs_review' THEN 'low' ELSE ? END,
               updated_at = ?
           WHERE work_id = ? AND doc_path = ?`
        )
        .run(event.reason, confidence, at, event.projectId, event.path);
    }

    return {
      handled: true,
      reason: `checkpoint_${event.reason}`,
      trajectoryIds: rows.map((r) => r.id),
    };
  }

  private onDocumentRestored(event: Extract<PluginHostEvent, { type: "document.restored" }>): HandleEventResult {
    const at = nowIso(event.at);
    const workName = this.getWorkName(event.projectId);
    const { chapterId, chapterTitle } = chapterFromPath(event.path);
    const diff = computeCharDiffRange(event.beforeText, event.afterText);
    const trajId = newId("trj");
    const groupId = computeLineageGroupId(event.projectId, chapterId, diff.deleted || diff.inserted || event.path);
    const affected: string[] = [trajId];

    this.db.transaction(() => {
      // Any open accepted suggestion whose text is no longer present after restore becomes invalidated
      const openAccepted = this.db.db
        .prepare(
          `SELECT * FROM edit_trajectories
           WHERE work_id = ? AND doc_path = ? AND lifecycle_state IN ('accepted_preserved', 'accepted_author_edited')`
        )
        .all(event.projectId, event.path) as unknown as TrajectoryRow[];

      for (const t of openAccepted) {
        if (t.final_text && !event.afterText.includes(t.final_text)) {
          this.db.db
            .prepare(
              `UPDATE edit_trajectories
               SET lifecycle_state = 'accepted_undone',
                   note = '因恢复历史版本而回退',
                   updated_at = ?
               WHERE id = ?`
            )
            .run(at, t.id);
          this.supersedePairsForTrajectory(t.id, "invalidated_by_restore", at);
          this.insertEvent({
            trajectoryId: t.id,
            workId: event.projectId,
            chapterId: t.chapter_id,
            eventType: "restored_override",
            sourceType: "author_original",
            stateBefore: t.lifecycle_state,
            stateAfter: "accepted_undone",
            beforeText: t.final_text,
            afterText: t.original_text,
            fromOffset: t.from_offset,
            toOffset: t.to_offset,
            paragraphFrom: t.paragraph_from,
            paragraphTo: t.paragraph_to,
            reason: `restore:${event.sourceType}:${event.sourceId ?? ""}`,
            basis: "document.restored",
            confidence: "high",
            createdAt: at,
          });
          affected.push(t.id);
        }
      }

      this.db.db
        .prepare(
          `INSERT INTO edit_trajectories (
            id, group_id, work_id, work_name, chapter_id, chapter_title, doc_path,
            suggestion_id, conversation_id, entry_id, provider, model, policy,
            document_version, base_hash, source_type, lifecycle_state,
            correlation_status, alignment_confidence, stabilization_basis, stabilization_confidence,
            from_offset, to_offset, paragraph_from, paragraph_to,
            context_before, context_after, original_text, proposed_text, final_text,
            change_type, note, started_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, ?, NULL, 'author_revision', 'restored_from_history',
                    'standalone', 'high', 'manual', 'high', ?, ?, NULL, NULL, '', '', ?, '', ?, 'plot_change', ?, ?, ?)`
        )
        .run(
          trajId,
          groupId,
          event.projectId,
          workName,
          chapterId,
          chapterTitle,
          event.path,
          event.sourceId ?? event.sourceType,
          diff.prefixLen,
          diff.newEnd,
          diff.deleted,
          diff.inserted,
          `从 ${event.sourceType} 恢复${event.sourceId ? ` (${event.sourceId})` : ""}`,
          at,
          at
        );

      this.insertEvent({
        trajectoryId: trajId,
        workId: event.projectId,
        chapterId,
        eventType: "restored_from_history",
        sourceType: "author_revision",
        stateBefore: null,
        stateAfter: "restored_from_history",
        beforeText: diff.deleted,
        afterText: diff.inserted,
        fromOffset: diff.prefixLen,
        toOffset: diff.newEnd,
        paragraphFrom: null,
        paragraphTo: null,
        reason: `${event.sourceType}:${event.sourceId ?? ""}`,
        basis: "document.restored",
        confidence: "high",
        createdAt: at,
      });
    });

    this.db.safeLog("info", "trajectory.restored", { workId: event.projectId, sourceType: event.sourceType });
    return { handled: true, reason: "restored_recorded", trajectoryIds: affected };
  }

  private getTrajectoryRow(id: string): TrajectoryRow | undefined {
    return this.db.db.prepare("SELECT * FROM edit_trajectories WHERE id = ?").get(id) as TrajectoryRow | undefined;
  }
}
