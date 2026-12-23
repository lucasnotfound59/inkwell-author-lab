import type { AuthorLabDb } from "./db.ts";
import { deterministicId, normalizeForFingerprint, sha256 } from "./utils.ts";

export function computePairFingerprint(workId: string, originalText: string, revisedText: string): string {
  const o = normalizeForFingerprint(originalText);
  const r = normalizeForFingerprint(revisedText);
  return sha256(`${workId}\u001f${o}\u001f${r}`).slice(0, 32);
}

export function computeLineageGroupId(workId: string, chapterId: string, seedText: string): string {
  const cleanSeed = normalizeForFingerprint(seedText).slice(0, 120);
  return deterministicId("grp", [workId, chapterId, cleanSeed || "empty"]);
}

export interface DedupResult {
  totalScanned: number;
  duplicatesMarked: number;
}

/**
 * Re-evaluates duplicate preference pairs within each work (and across compiled drafts
 * of the same work) WITHOUT deleting rows or losing lineage relations.
 * Marks later occurrences `is_duplicate = 1`, `duplicate_of_sample_id = <canonical>`.
 */
export function runDeduplication(db: AuthorLabDb, workId?: string): DedupResult {
  const whereClause = workId ? "WHERE work_id = ?" : "";
  const args = workId ? [workId] : [];

  const rows = db.db
    .prepare(
      `SELECT sample_id, work_id, chapter_id, original_text, revised_text, chosen_text, rejected_text,
              dedup_fingerprint, superseded, excluded, author_confirmed, created_at
       FROM preference_pairs
       ${whereClause}
       ORDER BY author_confirmed DESC, excluded ASC, superseded ASC, created_at ASC, sample_id ASC`
    )
    .all(...args) as Array<{
    sample_id: string;
    work_id: string;
    chapter_id: string;
    original_text: string;
    revised_text: string;
    chosen_text: string;
    rejected_text: string;
    dedup_fingerprint: string;
    superseded: number;
    excluded: number;
    author_confirmed: number;
    created_at: string;
  }>;

  const seenByKey = new Map<string, string>();
  let duplicatesMarked = 0;

  const updateStmt = db.db.prepare(
    `UPDATE preference_pairs
     SET dedup_fingerprint = ?, is_duplicate = ?, duplicate_of_sample_id = ?
     WHERE sample_id = ?`
  );

  db.transaction(() => {
    for (const row of rows) {
      const fp = row.dedup_fingerprint || computePairFingerprint(row.work_id, row.original_text, row.revised_text);
      const scopeKey = `${row.work_id}:${fp}`;
      if (row.superseded) {
        updateStmt.run(fp, 0, null, row.sample_id);
        continue;
      }
      const canonical = seenByKey.get(scopeKey);
      if (canonical && canonical !== row.sample_id) {
        updateStmt.run(fp, 1, canonical, row.sample_id);
        duplicatesMarked += 1;
      } else {
        seenByKey.set(scopeKey, row.sample_id);
        updateStmt.run(fp, 0, null, row.sample_id);
      }
    }
  });

  return { totalScanned: rows.length, duplicatesMarked };
}
