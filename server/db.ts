import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  SCHEMA_VERSION,
  type PluginSettings,
  type VersionSourceType,
  type WorkAuthorization,
} from "../shared/types.ts";
import { nowIso, safeJsonParse } from "./utils.ts";

export interface SafeLogEntry {
  level: "info" | "warn" | "error";
  code: string;
  at: string;
  meta?: Record<string, string | number | boolean | null>;
}

const DEFAULT_SETTINGS_KEY = "global_settings";

const MIGRATION_1_SQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS source_documents (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL,
  work_name TEXT NOT NULL,
  chapter_id TEXT NOT NULL,
  chapter_title TEXT NOT NULL,
  source_path TEXT NOT NULL,
  source_format TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  char_count INTEGER NOT NULL DEFAULT 0,
  imported_at TEXT NOT NULL,
  UNIQUE(work_id, chapter_id, content_hash)
);
CREATE INDEX IF NOT EXISTS idx_source_documents_work ON source_documents(work_id, chapter_id);
CREATE INDEX IF NOT EXISTS idx_source_documents_hash ON source_documents(content_hash);

CREATE TABLE IF NOT EXISTS document_versions (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES source_documents(id) ON DELETE CASCADE,
  work_id TEXT NOT NULL,
  work_name TEXT NOT NULL,
  chapter_id TEXT NOT NULL,
  chapter_title TEXT NOT NULL,
  version_label TEXT NOT NULL,
  version_order INTEGER NOT NULL DEFAULT 1,
  source_type TEXT NOT NULL DEFAULT 'unknown',
  author_confirmed INTEGER NOT NULL DEFAULT 0,
  training_allowed INTEGER NOT NULL DEFAULT 0,
  content_hash TEXT NOT NULL,
  text_content TEXT NOT NULL,
  char_count INTEGER NOT NULL DEFAULT 0,
  parent_version_id TEXT,
  host_revision_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(work_id, chapter_id, content_hash, version_order)
);
CREATE INDEX IF NOT EXISTS idx_document_versions_work_chapter ON document_versions(work_id, chapter_id, version_order);
CREATE INDEX IF NOT EXISTS idx_document_versions_hash ON document_versions(content_hash);

CREATE TABLE IF NOT EXISTS edit_trajectories (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  work_id TEXT NOT NULL,
  work_name TEXT NOT NULL,
  chapter_id TEXT NOT NULL,
  chapter_title TEXT NOT NULL,
  doc_path TEXT NOT NULL,
  suggestion_id TEXT,
  conversation_id TEXT,
  entry_id TEXT,
  provider TEXT,
  model TEXT,
  policy TEXT,
  document_version TEXT,
  base_hash TEXT,
  source_type TEXT NOT NULL DEFAULT 'unknown',
  lifecycle_state TEXT NOT NULL,
  correlation_status TEXT NOT NULL DEFAULT 'standalone',
  alignment_confidence TEXT NOT NULL DEFAULT 'medium',
  stabilization_basis TEXT NOT NULL DEFAULT 'none',
  stabilization_confidence TEXT NOT NULL DEFAULT 'low',
  from_offset INTEGER,
  to_offset INTEGER,
  paragraph_from INTEGER,
  paragraph_to INTEGER,
  context_before TEXT NOT NULL DEFAULT '',
  context_after TEXT NOT NULL DEFAULT '',
  original_text TEXT NOT NULL DEFAULT '',
  proposed_text TEXT NOT NULL DEFAULT '',
  final_text TEXT NOT NULL DEFAULT '',
  change_type TEXT NOT NULL DEFAULT 'unknown',
  note TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_edit_trajectories_work_doc ON edit_trajectories(work_id, doc_path);
CREATE INDEX IF NOT EXISTS idx_edit_trajectories_suggestion ON edit_trajectories(suggestion_id);
CREATE INDEX IF NOT EXISTS idx_edit_trajectories_state ON edit_trajectories(lifecycle_state);
CREATE INDEX IF NOT EXISTS idx_edit_trajectories_group ON edit_trajectories(group_id);

CREATE TABLE IF NOT EXISTS edit_events (
  id TEXT PRIMARY KEY,
  trajectory_id TEXT NOT NULL REFERENCES edit_trajectories(id) ON DELETE CASCADE,
  work_id TEXT NOT NULL,
  chapter_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  source_type TEXT NOT NULL DEFAULT 'unknown',
  state_before TEXT,
  state_after TEXT NOT NULL,
  before_text TEXT NOT NULL DEFAULT '',
  after_text TEXT NOT NULL DEFAULT '',
  from_offset INTEGER,
  to_offset INTEGER,
  paragraph_from INTEGER,
  paragraph_to INTEGER,
  reason TEXT NOT NULL DEFAULT '',
  basis TEXT NOT NULL DEFAULT '',
  confidence TEXT NOT NULL DEFAULT 'medium',
  content_hash TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_edit_events_trajectory ON edit_events(trajectory_id, created_at);
CREATE INDEX IF NOT EXISTS idx_edit_events_work ON edit_events(work_id, created_at);

CREATE TABLE IF NOT EXISTS preference_pairs (
  sample_id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  work_id TEXT NOT NULL,
  work_name TEXT NOT NULL,
  chapter_id TEXT NOT NULL,
  chapter_title TEXT NOT NULL,
  doc_path TEXT NOT NULL DEFAULT '',
  trajectory_id TEXT REFERENCES edit_trajectories(id) ON DELETE SET NULL,
  source_version_id TEXT REFERENCES document_versions(id) ON DELETE SET NULL,
  target_version_id TEXT REFERENCES document_versions(id) ON DELETE SET NULL,
  origin_kind TEXT NOT NULL DEFAULT 'history',
  source_type TEXT NOT NULL DEFAULT 'unknown',
  alignment_kind TEXT NOT NULL DEFAULT 'one_to_one',
  alignment_confidence TEXT NOT NULL DEFAULT 'medium',
  change_type TEXT NOT NULL DEFAULT 'unknown',
  change_reasons_json TEXT NOT NULL DEFAULT '[]',
  secondary_change_types_json TEXT NOT NULL DEFAULT '[]',
  context_before TEXT NOT NULL DEFAULT '',
  context_after TEXT NOT NULL DEFAULT '',
  original_text TEXT NOT NULL DEFAULT '',
  revised_text TEXT NOT NULL DEFAULT '',
  final_text TEXT NOT NULL DEFAULT '',
  chosen_text TEXT NOT NULL DEFAULT '',
  rejected_text TEXT NOT NULL DEFAULT '',
  preference_label TEXT NOT NULL DEFAULT 'undecided',
  label_strength TEXT NOT NULL DEFAULT 'implicit',
  author_confirmed INTEGER NOT NULL DEFAULT 0,
  training_allowed INTEGER NOT NULL DEFAULT 0,
  review_status TEXT NOT NULL DEFAULT 'pending',
  excluded INTEGER NOT NULL DEFAULT 0,
  exclude_reason TEXT NOT NULL DEFAULT '',
  superseded INTEGER NOT NULL DEFAULT 0,
  is_duplicate INTEGER NOT NULL DEFAULT 0,
  duplicate_of_sample_id TEXT,
  dedup_fingerprint TEXT NOT NULL DEFAULT '',
  length_delta INTEGER NOT NULL DEFAULT 0,
  length_relation TEXT NOT NULL DEFAULT 'equal',
  provider TEXT,
  model TEXT,
  policy TEXT,
  feedback_tags_json TEXT NOT NULL DEFAULT '[]',
  feedback_note TEXT NOT NULL DEFAULT '',
  review_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_preference_pairs_work ON preference_pairs(work_id, chapter_id);
CREATE INDEX IF NOT EXISTS idx_preference_pairs_review ON preference_pairs(review_status, excluded, superseded, is_duplicate);
CREATE INDEX IF NOT EXISTS idx_preference_pairs_group ON preference_pairs(group_id);
CREATE INDEX IF NOT EXISTS idx_preference_pairs_fingerprint ON preference_pairs(dedup_fingerprint);
CREATE INDEX IF NOT EXISTS idx_preference_pairs_trajectory ON preference_pairs(trajectory_id);

CREATE TABLE IF NOT EXISTS author_feedback (
  id TEXT PRIMARY KEY,
  suggestion_id TEXT NOT NULL,
  trajectory_id TEXT REFERENCES edit_trajectories(id) ON DELETE SET NULL,
  sample_id TEXT REFERENCES preference_pairs(sample_id) ON DELETE SET NULL,
  work_id TEXT NOT NULL,
  chapter_id TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_author_feedback_suggestion ON author_feedback(suggestion_id);
CREATE INDEX IF NOT EXISTS idx_author_feedback_work ON author_feedback(work_id);

CREATE TABLE IF NOT EXISTS sample_reviews (
  id TEXT PRIMARY KEY,
  sample_id TEXT NOT NULL REFERENCES preference_pairs(sample_id) ON DELETE CASCADE,
  work_id TEXT NOT NULL,
  action TEXT NOT NULL,
  previous_status TEXT,
  new_status TEXT NOT NULL,
  previous_label TEXT,
  new_label TEXT,
  change_type TEXT,
  training_allowed INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sample_reviews_sample ON sample_reviews(sample_id, created_at);
CREATE INDEX IF NOT EXISTS idx_sample_reviews_work ON sample_reviews(work_id);

CREATE TABLE IF NOT EXISTS import_batches (
  id TEXT PRIMARY KEY,
  batch_type TEXT NOT NULL DEFAULT 'files',
  work_id TEXT NOT NULL,
  work_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  total_items INTEGER NOT NULL DEFAULT 0,
  processed_items INTEGER NOT NULL DEFAULT 0,
  skipped_items INTEGER NOT NULL DEFAULT 0,
  pairs_created INTEGER NOT NULL DEFAULT 0,
  duplicates_found INTEGER NOT NULL DEFAULT 0,
  cursor_index INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT NOT NULL DEFAULT '[]',
  error_message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_import_batches_work ON import_batches(work_id, created_at);
CREATE INDEX IF NOT EXISTS idx_import_batches_status ON import_batches(status);

CREATE TABLE IF NOT EXISTS export_history (
  id TEXT PRIMARY KEY,
  export_type TEXT NOT NULL,
  format TEXT NOT NULL,
  work_id TEXT,
  filename TEXT NOT NULL,
  sample_count INTEGER NOT NULL DEFAULT 0,
  include_unconfirmed INTEGER NOT NULL DEFAULT 0,
  include_weak_labels INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL,
  determinism_key TEXT NOT NULL,
  exported_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_export_history_work ON export_history(work_id, exported_at);

CREATE TABLE IF NOT EXISTS plugin_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

export function createDefaultSettings(at = nowIso()): PluginSettings {
  return {
    captureEnabled: false,
    paused: false,
    crossWorkSharing: false,
    networkAllowed: false,
    defaultSourceType: "unknown",
    works: {},
    updatedAt: at,
  };
}

export class AuthorLabDb {
  readonly dbPath: string;
  readonly db: DatabaseSync;
  private txDepth = 0;
  private closed = false;
  readonly logs: SafeLogEntry[] = [];

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.configure();
    this.migrate();
  }

  private configure(): void {
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA trusted_schema = OFF;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    if (this.dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
    }
  }

  private migrate(): void {
    const versionRow = this.db.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined;
    const current = Number(versionRow?.user_version ?? 0);
    if (current >= SCHEMA_VERSION) {
      return;
    }
    this.transaction(() => {
      if (current < 1) {
        this.db.exec(MIGRATION_1_SQL);
        this.db
          .prepare(
            "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)"
          )
          .run(1, "initial_author_lab_schema", nowIso());
        this.db.exec("PRAGMA user_version = 1;");
      }
    });
    this.safeLog("info", "db.migrated", { version: SCHEMA_VERSION });
  }

  transaction<T>(fn: () => T): T {
    const isOuter = this.txDepth === 0;
    const savepoint = `sp_${this.txDepth}`;
    this.txDepth += 1;
    if (isOuter) {
      this.db.exec("BEGIN IMMEDIATE;");
    } else {
      this.db.exec(`SAVEPOINT ${savepoint};`);
    }
    try {
      const result = fn();
      if (isOuter) {
        this.db.exec("COMMIT;");
      } else {
        this.db.exec(`RELEASE SAVEPOINT ${savepoint};`);
      }
      return result;
    } catch (err) {
      try {
        if (isOuter) {
          this.db.exec("ROLLBACK;");
        } else {
          this.db.exec(`ROLLBACK TO SAVEPOINT ${savepoint};`);
          this.db.exec(`RELEASE SAVEPOINT ${savepoint};`);
        }
      } catch {
        // preserve original error
      }
      throw err;
    } finally {
      this.txDepth -= 1;
    }
  }

  getSettings(): PluginSettings {
    const row = this.db
      .prepare("SELECT value_json, updated_at FROM plugin_settings WHERE key = ?")
      .get(DEFAULT_SETTINGS_KEY) as { value_json: string; updated_at: string } | undefined;
    if (!row) {
      return createDefaultSettings();
    }
    const parsed = safeJsonParse<Partial<PluginSettings>>(row.value_json, {});
    const works: Record<string, WorkAuthorization> = {};
    if (parsed.works && typeof parsed.works === "object") {
      for (const [k, v] of Object.entries(parsed.works)) {
        if (v && typeof v === "object") {
          works[k] = {
            workId: typeof v.workId === "string" ? v.workId : k,
            workName: typeof v.workName === "string" ? v.workName : k,
            allowHistoryImport: Boolean(v.allowHistoryImport),
            allowLiveCapture: Boolean(v.allowLiveCapture),
            allowTraining: Boolean(v.allowTraining),
            updatedAt: typeof v.updatedAt === "string" ? v.updatedAt : row.updated_at,
          };
        }
      }
    }
    return {
      captureEnabled: Boolean(parsed.captureEnabled),
      paused: Boolean(parsed.paused),
      crossWorkSharing: Boolean(parsed.crossWorkSharing),
      networkAllowed: false,
      defaultSourceType: isSourceType(parsed.defaultSourceType) ? parsed.defaultSourceType : "unknown",
      works,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : row.updated_at,
    };
  }

  saveSettings(
    patch: Partial<Pick<PluginSettings, "captureEnabled" | "paused" | "crossWorkSharing" | "defaultSourceType">>
  ): PluginSettings {
    const current = this.getSettings();
    const updatedAt = nowIso();
    const next: PluginSettings = {
      captureEnabled: patch.captureEnabled !== undefined ? Boolean(patch.captureEnabled) : current.captureEnabled,
      paused: patch.paused !== undefined ? Boolean(patch.paused) : current.paused,
      crossWorkSharing:
        patch.crossWorkSharing !== undefined ? Boolean(patch.crossWorkSharing) : current.crossWorkSharing,
      networkAllowed: false,
      defaultSourceType:
        patch.defaultSourceType && isSourceType(patch.defaultSourceType)
          ? patch.defaultSourceType
          : current.defaultSourceType,
      works: current.works,
      updatedAt,
    };
    this.persistSettings(next);
    this.safeLog("info", "settings.saved", {
      captureEnabled: next.captureEnabled,
      paused: next.paused,
      crossWorkSharing: next.crossWorkSharing,
    });
    return next;
  }

  getWorkAuth(workId: string): WorkAuthorization {
    const settings = this.getSettings();
    const existing = settings.works[workId];
    if (existing) return existing;
    return {
      workId,
      workName: workId,
      allowHistoryImport: false,
      allowLiveCapture: false,
      allowTraining: false,
      updatedAt: settings.updatedAt,
    };
  }

  setWorkAuth(input: {
    workId: string;
    workName?: string;
    allowHistoryImport?: boolean;
    allowLiveCapture?: boolean;
    allowTraining?: boolean;
  }): PluginSettings {
    const settings = this.getSettings();
    const existing = settings.works[input.workId];
    const updatedAt = nowIso();
    settings.works[input.workId] = {
      workId: input.workId,
      workName: input.workName?.trim() || existing?.workName || input.workId,
      allowHistoryImport:
        input.allowHistoryImport !== undefined
          ? Boolean(input.allowHistoryImport)
          : (existing?.allowHistoryImport ?? false),
      allowLiveCapture:
        input.allowLiveCapture !== undefined
          ? Boolean(input.allowLiveCapture)
          : (existing?.allowLiveCapture ?? false),
      allowTraining:
        input.allowTraining !== undefined ? Boolean(input.allowTraining) : (existing?.allowTraining ?? false),
      updatedAt,
    };
    settings.updatedAt = updatedAt;
    this.persistSettings(settings);
    this.safeLog("info", "settings.workAuth", {
      workId: input.workId,
      allowHistoryImport: settings.works[input.workId]!.allowHistoryImport,
      allowLiveCapture: settings.works[input.workId]!.allowLiveCapture,
      allowTraining: settings.works[input.workId]!.allowTraining,
    });
    return settings;
  }

  private persistSettings(settings: PluginSettings): void {
    this.db
      .prepare(
        `INSERT INTO plugin_settings (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      )
      .run(DEFAULT_SETTINGS_KEY, JSON.stringify(settings), settings.updatedAt);
  }

  deleteWorkData(workId: string): { deleted: boolean; workId: string } {
    this.transaction(() => {
      this.db.prepare("DELETE FROM sample_reviews WHERE work_id = ?").run(workId);
      this.db.prepare("DELETE FROM author_feedback WHERE work_id = ?").run(workId);
      this.db.prepare("DELETE FROM preference_pairs WHERE work_id = ?").run(workId);
      this.db.prepare("DELETE FROM edit_events WHERE work_id = ?").run(workId);
      this.db.prepare("DELETE FROM edit_trajectories WHERE work_id = ?").run(workId);
      this.db.prepare("DELETE FROM document_versions WHERE work_id = ?").run(workId);
      this.db.prepare("DELETE FROM source_documents WHERE work_id = ?").run(workId);
      this.db.prepare("DELETE FROM import_batches WHERE work_id = ?").run(workId);
      this.db.prepare("DELETE FROM export_history WHERE work_id = ?").run(workId);

      const settings = this.getSettings();
      if (settings.works[workId]) {
        delete settings.works[workId];
        settings.updatedAt = nowIso();
        this.persistSettings(settings);
      }
    });
    this.safeLog("info", "data.deletedWork", { workId });
    return { deleted: true, workId };
  }

  wipeAllData(): { wiped: boolean } {
    this.transaction(() => {
      this.db.exec(`
        DELETE FROM sample_reviews;
        DELETE FROM author_feedback;
        DELETE FROM preference_pairs;
        DELETE FROM edit_events;
        DELETE FROM edit_trajectories;
        DELETE FROM document_versions;
        DELETE FROM source_documents;
        DELETE FROM import_batches;
        DELETE FROM export_history;
        DELETE FROM plugin_settings;
      `);
    });
    this.safeLog("info", "data.wipedAll", {});
    return { wiped: true };
  }

  safeLog(
    level: SafeLogEntry["level"],
    code: string,
    meta?: Record<string, string | number | boolean | null>
  ): void {
    // Intentionally never logs prose, prompt, reply, tokens, or secrets.
    const entry: SafeLogEntry = { level, code, at: nowIso() };
    if (meta) entry.meta = meta;
    this.logs.push(entry);
    if (this.logs.length > 200) {
      this.logs.shift();
    }
  }

  getUserVersion(): number {
    const row = this.db.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined;
    return Number(row?.user_version ?? 0);
  }

  listTables(): string[] {
    const rows = this.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as Array<{ name: string }>;
    return rows.map((r) => r.name);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}

function isSourceType(val: unknown): val is VersionSourceType {
  return (
    val === "author_original" ||
    val === "author_revision" ||
    val === "ai_assisted" ||
    val === "ai_unconfirmed" ||
    val === "other_editor" ||
    val === "unknown"
  );
}
