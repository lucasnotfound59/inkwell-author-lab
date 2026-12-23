import type { PairReviewInput, PreferenceLabel, PreferencePairView } from "../shared/types.ts";
import { getPair } from "./analytics.ts";
import type { AuthorLabDb } from "./db.ts";
import { newId, nowIso } from "./utils.ts";

export function reviewPair(db: AuthorLabDb, input: PairReviewInput): PreferencePairView {
  const existing = getPair(db, input.sampleId);
  if (!existing) {
    throw new Error(`未找到偏好样本：${input.sampleId}`);
  }

  const at = nowIso();
  const nextLabel: PreferenceLabel = input.preferenceLabel ?? existing.preferenceLabel;
  const nextChangeType = input.changeType ?? existing.changeType;
  const nextStatus = input.reviewStatus;
  const isConfirmed = nextStatus === "confirmed";
  const isExcluded = nextStatus === "excluded";

  // Resolve chosen/rejected explicitly based on author judgment
  let chosenText = existing.chosenText;
  let rejectedText = existing.rejectedText;
  if (nextLabel === "original_better") {
    chosenText = existing.originalText;
    rejectedText = existing.finalText || existing.revisedText;
  } else if (nextLabel === "revised_better") {
    chosenText = existing.finalText || existing.revisedText;
    rejectedText = existing.originalText;
  } else if (nextLabel === "both_acceptable" || nextLabel === "neither" || nextLabel === "undecided") {
    // Non-binary judgments MUST NOT be forced into training chosen/rejected!
    chosenText = "";
    rejectedText = "";
  }

  const canTrain =
    isConfirmed &&
    Boolean(input.trainingAllowed ?? existing.trainingAllowed) &&
    (nextLabel === "original_better" || nextLabel === "revised_better") &&
    Boolean(chosenText.trim()) &&
    Boolean(rejectedText.trim()) &&
    chosenText.trim() !== rejectedText.trim();

  const labelStrength = isConfirmed || isExcluded ? "explicit" : existing.labelStrength;
  const nextReviewNote = input.reviewNote !== undefined ? input.reviewNote.trim() : existing.reviewNote;
  const nextExcludeReason = isExcluded
    ? (input.excludeReason?.trim() || nextReviewNote || "作者手动排除")
    : "";

  const mergedTags =
    input.tags !== undefined
      ? [...new Set(input.tags.map((t) => t.trim()).filter(Boolean))]
      : existing.feedbackTags;

  db.transaction(() => {
    db.db
      .prepare(
        `UPDATE preference_pairs
         SET review_status = ?,
             preference_label = ?,
             change_type = ?,
             chosen_text = ?,
             rejected_text = ?,
             label_strength = ?,
             author_confirmed = ?,
             training_allowed = ?,
             excluded = ?,
             exclude_reason = ?,
             review_note = ?,
             feedback_tags_json = ?,
             updated_at = ?
         WHERE sample_id = ?`
      )
      .run(
        nextStatus,
        nextLabel,
        nextChangeType,
        chosenText,
        rejectedText,
        labelStrength,
        isConfirmed ? 1 : 0,
        canTrain ? 1 : 0,
        isExcluded ? 1 : 0,
        nextExcludeReason,
        nextReviewNote,
        JSON.stringify(mergedTags),
        at,
        existing.sampleId
      );

    db.db
      .prepare(
        `INSERT INTO sample_reviews (
          id, sample_id, work_id, action, previous_status, new_status,
          previous_label, new_label, change_type, training_allowed, note, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        newId("rev"),
        existing.sampleId,
        existing.workId,
        nextStatus,
        existing.reviewStatus,
        nextStatus,
        existing.preferenceLabel,
        nextLabel,
        nextChangeType,
        canTrain ? 1 : 0,
        nextReviewNote || nextExcludeReason,
        at
      );

    if (isConfirmed && existing.trajectoryId) {
      db.db
        .prepare(
          `UPDATE edit_trajectories
           SET stabilization_basis = 'author_confirmed',
               stabilization_confidence = 'high',
               change_type = ?,
               updated_at = ?
           WHERE id = ?`
        )
        .run(nextChangeType, at, existing.trajectoryId);
    }
  });

  db.safeLog("info", "pair.reviewed", {
    sampleId: existing.sampleId,
    status: nextStatus,
    trainingAllowed: canTrain,
  });

  return getPair(db, existing.sampleId)!;
}

export function batchExcludePairs(
  db: AuthorLabDb,
  sampleIds: string[],
  reason = "批量排除"
): { updated: number } {
  const at = nowIso();
  let updated = 0;
  db.transaction(() => {
    for (const sampleId of sampleIds) {
      const existing = getPair(db, sampleId);
      if (!existing) continue;
      db.db
        .prepare(
          `UPDATE preference_pairs
           SET excluded = 1,
               review_status = 'excluded',
               training_allowed = 0,
               exclude_reason = ?,
               updated_at = ?
           WHERE sample_id = ?`
        )
        .run(reason, at, sampleId);
      db.db
        .prepare(
          `INSERT INTO sample_reviews (
            id, sample_id, work_id, action, previous_status, new_status,
            previous_label, new_label, change_type, training_allowed, note, created_at
          ) VALUES (?, ?, ?, 'batch_exclude', ?, 'excluded', ?, ?, ?, 0, ?, ?)`
        )
        .run(
          newId("rev"),
          sampleId,
          existing.workId,
          existing.reviewStatus,
          existing.preferenceLabel,
          existing.preferenceLabel,
          existing.changeType,
          reason,
          at
        );
      updated += 1;
    }
  });
  return { updated };
}

export function restorePairs(db: AuthorLabDb, sampleIds: string[]): { updated: number } {
  const at = nowIso();
  let updated = 0;
  db.transaction(() => {
    for (const sampleId of sampleIds) {
      const existing = getPair(db, sampleId);
      if (!existing) continue;
      const restoredStatus = existing.alignmentConfidence === "low" ? "needs_review" : "pending";
      db.db
        .prepare(
          `UPDATE preference_pairs
           SET excluded = 0,
               review_status = ?,
               exclude_reason = '',
               author_confirmed = 0,
               training_allowed = 0,
               updated_at = ?
           WHERE sample_id = ?`
        )
        .run(restoredStatus, at, sampleId);
      db.db
        .prepare(
          `INSERT INTO sample_reviews (
            id, sample_id, work_id, action, previous_status, new_status,
            previous_label, new_label, change_type, training_allowed, note, created_at
          ) VALUES (?, ?, ?, 'restore', ?, ?, ?, ?, ?, 0, '恢复已排除样本', ?)`
        )
        .run(
          newId("rev"),
          sampleId,
          existing.workId,
          existing.reviewStatus,
          restoredStatus,
          existing.preferenceLabel,
          existing.preferenceLabel,
          existing.changeType,
          at
        );
      updated += 1;
    }
  });
  return { updated };
}
