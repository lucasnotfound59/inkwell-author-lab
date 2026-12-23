export const PLUGIN_ID = "author-lab" as const;
export const PLUGIN_VERSION = "0.1.0" as const;
export const PLUGIN_API_VERSION = 1 as const;
export const SCHEMA_VERSION = 1 as const;

export type PluginPermission =
  | "documents.read"
  | "revisions.read"
  | "suggestions.read"
  | "editing.subscribe"
  | "plugin.storage";

export interface ChangeGroup {
  from: number;
  to: number;
  inserted?: string;
  deleted?: string;
  oldFrom?: number;
  oldTo?: number;
  newFrom?: number;
  newTo?: number;
}

export interface SuggestionReviewItem {
  id: string;
  line: number;
  original: string;
  replacement: string;
  from: number;
  to: number;
  paragraphFrom: number;
  paragraphTo: number;
  state: string;
  note?: string;
  contextBefore: string;
  contextAfter: string;
}

export type PluginHostEvent =
  | {
      type: "document.saved";
      at: string | number;
      projectId: string;
      path: string;
      priorHash: string;
      hash: string;
      priorText: string;
      text: string;
      revisionIds: string[];
      changes: ChangeGroup[];
    }
  | {
      type: "document.switched";
      at: string | number;
      projectId: string;
      fromPath?: string;
      toPath: string;
      text?: string;
      hash?: string;
    }
  | {
      type: "document.checkpoint";
      at: string | number;
      projectId: string;
      path: string;
      hash: string;
      text: string;
      reason: "save" | "paragraph_leave" | "chapter_switch" | "chapter_complete" | "manual";
      paragraphFrom?: number;
      paragraphTo?: number;
    }
  | {
      type: "document.restored";
      at: string | number;
      projectId: string;
      path: string;
      beforeText: string;
      afterText: string;
      sourceType: "revision" | "snapshot" | "draft";
      sourceId?: string;
    }
  | {
      type: "suggestion.proposed";
      at: string | number;
      projectId: string;
      path: string;
      baseHash: string;
      documentVersion: string;
      conversationId: string;
      entryId: string;
      provider: string;
      model?: string;
      policy: string;
      prompt: string;
      reply: string;
      reviews: SuggestionReviewItem[];
    }
  | {
      type: "suggestion.decided";
      at: string | number;
      projectId: string;
      path: string;
      suggestionId: string;
      decision: "accepted" | "rejected" | "undone" | "redone" | "conflict" | "invalid" | "dismissed";
      reason?: string;
      beforeText?: string;
      afterText?: string;
      from?: number;
      to?: number;
      paragraphFrom?: number;
      paragraphTo?: number;
      hash?: string;
    }
  | {
      type: "suggestion.feedback";
      at: string | number;
      projectId: string;
      path: string;
      suggestionId: string;
      tags: string[];
      note: string;
    };

export interface AuthorizedProject {
  id: string;
  name: string;
  read?: boolean;
  subscribe?: boolean;
}

export interface HostDocumentItem {
  path: string;
  hash?: string;
  size?: number;
  updatedAt?: string | number;
}

export interface HostDocumentContent {
  path: string;
  text: string;
  hash: string;
  readOnly?: boolean;
}

export interface HostRevisionSummary {
  id: string;
  created?: number | string;
  at?: number | string;
  reason?: string;
  summary?: string;
  path?: string;
}

export interface HostRevisionDetail {
  id: string;
  created?: number | string;
  at?: number | string;
  reason?: string;
  text?: string;
  beforeText?: string;
  afterText?: string;
  priorText?: string;
  hash?: string;
}

export interface HostSnapshotSummary {
  id: string;
  created?: number | string;
  at?: number | string;
  reason?: string;
}

export interface HostSnapshotContent {
  id: string;
  text: string;
  hash?: string;
  created?: number | string;
}

export interface PluginStorageInfo {
  dir: string;
  bytes?: number;
  files?: number;
}

export type RpcHandler = (params: unknown, meta?: { projectId?: string }) => Promise<unknown> | unknown;

export interface PluginContext {
  pluginId: string;
  apiVersion: number;
  permissions: {
    list(): PluginPermission[];
    has(permission: PluginPermission): boolean;
    projectGrants(): Record<string, { read?: boolean; subscribe?: boolean }>;
  };
  events: {
    on(handler: (event: PluginHostEvent) => Promise<void> | void): () => void;
  };
  documents: {
    listAuthorizedProjects(): Promise<AuthorizedProject[]> | AuthorizedProject[];
    list(projectId: string): Promise<(string | HostDocumentItem)[]> | (string | HostDocumentItem)[];
    read(projectId: string, path: string): Promise<HostDocumentContent> | HostDocumentContent;
  };
  revisions: {
    list(projectId: string, path: string, before?: string): Promise<HostRevisionSummary[]> | HostRevisionSummary[];
    get(projectId: string, path: string, id: string): Promise<HostRevisionDetail> | HostRevisionDetail;
    snapshots(projectId: string, path: string): Promise<HostSnapshotSummary[]> | HostSnapshotSummary[];
    snapshotContent(projectId: string, path: string, id: string): Promise<HostSnapshotContent> | HostSnapshotContent;
  };
  storage: {
    dir: string;
    info(): Promise<PluginStorageInfo> | PluginStorageInfo;
  };
  ui: {
    registerRpc(method: string, handler: RpcHandler): void;
  };
}

// ---------- Domain Enums & Labels ----------

export type ChangeType =
  | "style_adjustment"
  | "emotional_expression"
  | "pacing_adjustment"
  | "dialogue_adjustment"
  | "rhetoric_adjustment"
  | "narrative_pov"
  | "characterization"
  | "plot_change"
  | "worldbuilding_fix"
  | "timeline_fix"
  | "typo_fix"
  | "formatting_change"
  | "unknown";

export const CHANGE_TYPES: readonly ChangeType[] = [
  "style_adjustment",
  "emotional_expression",
  "pacing_adjustment",
  "dialogue_adjustment",
  "rhetoric_adjustment",
  "narrative_pov",
  "characterization",
  "plot_change",
  "worldbuilding_fix",
  "timeline_fix",
  "typo_fix",
  "formatting_change",
  "unknown",
] as const;

export const CHANGE_TYPE_LABELS: Record<ChangeType, string> = {
  style_adjustment: "文风调整",
  emotional_expression: "情绪表达",
  pacing_adjustment: "节奏调整",
  dialogue_adjustment: "对白调整",
  rhetoric_adjustment: "修辞润色",
  narrative_pov: "叙事视角",
  characterization: "人物塑造",
  plot_change: "情节变动",
  worldbuilding_fix: "设定修正",
  timeline_fix: "时间线修正",
  typo_fix: "错别字修正",
  formatting_change: "格式标点",
  unknown: "未分类",
};

export type VersionSourceType =
  | "author_original"
  | "author_revision"
  | "ai_assisted"
  | "ai_unconfirmed"
  | "other_editor"
  | "unknown";

export const SOURCE_TYPE_LABELS: Record<VersionSourceType, string> = {
  author_original: "作者原创",
  author_revision: "作者自主修订",
  ai_assisted: "AI 辅助修订",
  ai_unconfirmed: "AI 生成但未经确认",
  other_editor: "他人编辑",
  unknown: "未知来源",
};

export type TrajectoryState =
  | "proposed"
  | "accepted_preserved"
  | "accepted_author_edited"
  | "accepted_undone"
  | "rejected_original_preserved"
  | "rejected_author_rewritten"
  | "conflict_or_invalid"
  | "author_direct_edit"
  | "restored_from_history";

export const LIFECYCLE_STATE_LABELS: Record<TrajectoryState, string> = {
  proposed: "已提出待决策",
  accepted_preserved: "已接受并保留",
  accepted_author_edited: "已接受并继续修改",
  accepted_undone: "已接受后撤销",
  rejected_original_preserved: "已拒绝并保留原文",
  rejected_author_rewritten: "已拒绝并自行重写",
  conflict_or_invalid: "冲突或失效",
  author_direct_edit: "作者直接编辑",
  restored_from_history: "从历史恢复",
};

export type PreferenceLabel =
  | "original_better"
  | "revised_better"
  | "both_acceptable"
  | "neither"
  | "undecided";

export const PREFERENCE_LABEL_LABELS: Record<PreferenceLabel, string> = {
  original_better: "原文更好",
  revised_better: "修改稿更好",
  both_acceptable: "都可以",
  neither: "都不喜欢",
  undecided: "无法判断",
};

export type LabelStrength = "explicit" | "implicit" | "none";
export type ConfidenceLevel = "high" | "medium" | "low";
export type ReviewStatus = "pending" | "confirmed" | "excluded" | "needs_review" | "deferred" | "superseded";

export const REVIEW_STATUS_LABELS: Record<ReviewStatus, string> = {
  pending: "待审阅",
  confirmed: "已确认",
  excluded: "已排除",
  needs_review: "待核对",
  deferred: "稍后处理",
  superseded: "已被后续替代",
};

export type AlignmentKind =
  | "one_to_one"
  | "one_to_many_split"
  | "many_to_one_merge"
  | "added"
  | "deleted"
  | "moved"
  | "large_rewrite"
  | "formatting_only"
  | "live_suggestion"
  | "live_author_edit";

export const ALIGNMENT_KIND_LABELS: Record<AlignmentKind, string> = {
  one_to_one: "一对一修改",
  one_to_many_split: "段落拆分 (1:N)",
  many_to_one_merge: "段落合并 (N:1)",
  added: "新增内容",
  deleted: "删除内容",
  moved: "段落移动",
  large_rewrite: "大段重写",
  formatting_only: "仅标点或格式",
  live_suggestion: "实时 AI 建议",
  live_author_edit: "实时作者修订",
};

export type StabilizationBasis =
  | "save"
  | "paragraph_leave"
  | "chapter_switch"
  | "chapter_complete"
  | "no_subsequent_overlap"
  | "author_confirmed"
  | "manual"
  | "none";

export type LengthRelation = "longer" | "shorter" | "equal";

export type ImportBatchStatus = "pending" | "running" | "cancelled" | "completed" | "failed";

export const FEEDBACK_TAG_OPTIONS: readonly string[] = [
  "文风不符",
  "过度解释",
  "破坏节奏",
  "人物失真",
  "视角错误",
  "设定冲突",
  "修改过多",
  "修改不足",
  "缺乏文学表现力",
  "不够大胆",
  "原文更好",
  "其他",
] as const;

export type ExportType = "preference_pairs" | "full_trajectories" | "metadata_only";
export type ExportFormat = "jsonl" | "json" | "csv";

// ---------- Settings ----------

export interface WorkAuthorization {
  workId: string;
  workName: string;
  allowHistoryImport: boolean;
  allowLiveCapture: boolean;
  allowTraining: boolean;
  updatedAt: string;
}

export interface PluginSettings {
  captureEnabled: boolean;
  paused: boolean;
  crossWorkSharing: boolean;
  networkAllowed: false;
  defaultSourceType: VersionSourceType;
  works: Record<string, WorkAuthorization>;
  updatedAt: string;
}

// ---------- Stored Record Shapes (API Views) ----------

export interface SourceDocumentView {
  id: string;
  workId: string;
  workName: string;
  chapterId: string;
  chapterTitle: string;
  sourcePath: string;
  sourceFormat: string;
  contentHash: string;
  charCount: number;
  importedAt: string;
}

export interface FeedbackEntryView {
  id: string;
  suggestionId: string;
  trajectoryId: string | null;
  sampleId: string | null;
  workId: string;
  chapterId: string;
  tags: string[];
  note: string;
  createdAt: string;
}

export interface EditEventView {
  id: string;
  trajectoryId: string;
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
  createdAt: string;
}

export interface TrajectoryView {
  id: string;
  groupId: string;
  workId: string;
  workName: string;
  chapterId: string;
  chapterTitle: string;
  docPath: string;
  suggestionId: string | null;
  conversationId: string | null;
  entryId: string | null;
  provider: string | null;
  model: string | null;
  policy: string | null;
  sourceType: VersionSourceType;
  lifecycleState: TrajectoryState;
  correlationStatus: "correlated" | "needs_review" | "ambiguous" | "standalone";
  alignmentConfidence: ConfidenceLevel;
  stabilizationBasis: StabilizationBasis;
  stabilizationConfidence: ConfidenceLevel;
  fromOffset: number | null;
  toOffset: number | null;
  paragraphFrom: number | null;
  paragraphTo: number | null;
  contextBefore: string;
  contextAfter: string;
  originalText: string;
  proposedText: string;
  finalText: string;
  changeType: ChangeType;
  note: string;
  startedAt: string;
  updatedAt: string;
  events: EditEventView[];
  feedback: FeedbackEntryView[];
}

export interface PreferencePairView {
  sampleId: string;
  groupId: string;
  workId: string;
  workName: string;
  chapterId: string;
  chapterTitle: string;
  docPath: string;
  trajectoryId: string | null;
  sourceVersionId: string | null;
  targetVersionId: string | null;
  originKind: "live" | "history";
  sourceType: VersionSourceType;
  alignmentKind: AlignmentKind;
  alignmentConfidence: ConfidenceLevel;
  changeType: ChangeType;
  changeReasons: string[];
  secondaryChangeTypes: ChangeType[];
  contextBefore: string;
  contextAfter: string;
  originalText: string;
  revisedText: string;
  finalText: string;
  chosenText: string;
  rejectedText: string;
  preferenceLabel: PreferenceLabel;
  labelStrength: LabelStrength;
  authorConfirmed: boolean;
  trainingAllowed: boolean;
  reviewStatus: ReviewStatus;
  excluded: boolean;
  excludeReason: string;
  superseded: boolean;
  isDuplicate: boolean;
  duplicateOfSampleId: string | null;
  lengthDelta: number;
  lengthRelation: LengthRelation;
  provider: string | null;
  model: string | null;
  policy: string | null;
  feedbackTags: string[];
  feedbackNote: string;
  reviewNote: string;
  createdAt: string;
  updatedAt: string;
}

export interface ImportFileInput {
  name: string;
  size: number;
  lastModified?: number;
  mimeType?: string;
  encoding: "utf8" | "base64";
  content: string;
}

export interface ImportStagingItem {
  clientId: string;
  fileName: string;
  fileSize: number;
  fileFormat: "docx" | "md" | "txt";
  contentHash: string;
  workId: string;
  workName: string;
  chapterId: string;
  chapterTitle: string;
  versionLabel: string;
  versionOrder: number;
  sourceType: VersionSourceType;
  authorConfirmed: boolean;
  trainingAllowed: boolean;
  encoding: "utf8" | "base64";
  content: string;
  charCount: number;
  duplicateInDb: boolean;
  warnings: string[];
}

export interface ImportSuggestionItem {
  clientId: string;
  fileName: string;
  fileSize: number;
  fileFormat: "docx" | "md" | "txt";
  contentHash: string;
  workId: string;
  workName: string;
  chapterId: string;
  chapterTitle: string;
  versionLabel: string;
  versionOrder: number;
  sourceType: VersionSourceType;
  authorConfirmed: boolean;
  trainingAllowed: boolean;
  charCount: number;
  duplicateInDb: boolean;
  warnings: string[];
}

export interface ImportBatchView {
  id: string;
  batchType: "files" | "inkwell";
  workId: string;
  workName: string;
  status: ImportBatchStatus;
  totalItems: number;
  processedItems: number;
  skippedItems: number;
  pairsCreated: number;
  duplicatesFound: number;
  cursorIndex: number;
  errorMessage: string;
  createdAt: string;
  updatedAt: string;
}

export interface OverviewStats {
  worksCount: number;
  chaptersCount: number;
  documentsCount: number;
  versionsCount: number;
  rawEventsCount: number;
  trajectoriesCount: number;
  candidatePairsCount: number;
  confirmedPairsCount: number;
  needsReviewCount: number;
  excludedCount: number;
  duplicateCount: number;
  trainingEligibleCount: number;
  storageDir: string;
  storageAvailable: boolean;
  settings: PluginSettings;
  works: Array<{
    workId: string;
    workName: string;
    chaptersCount: number;
    pairsCount: number;
    confirmedCount: number;
    allowHistoryImport: boolean;
    allowLiveCapture: boolean;
    allowTraining: boolean;
  }>;
  analytics: AnalyticsSummary;
}

export interface AnalyticsSummary {
  totalPairs: number;
  activePairs: number;
  lengthDistribution: {
    longer: number;
    shorter: number;
    equal: number;
  };
  outcomeDistribution: Record<string, number>;
  chapterDistribution: Array<{ workId: string; workName: string; chapterId: string; chapterTitle: string; count: number }>;
  changeTypeDistribution: Array<{ changeType: ChangeType; label: string; count: number }>;
  sourceDistribution: Array<{ sourceType: VersionSourceType; label: string; count: number }>;
  aiParticipationRatio: number;
  explicitFeedbackRatio: number;
  implicitOnlyRatio: number;
  duplicateRate: number;
  lowConfidenceRate: number;
  confirmedRate: number;
  warnings: string[];
}

export interface PairFilter {
  workId?: string;
  chapterId?: string;
  from?: string;
  to?: string;
  changeType?: ChangeType | "";
  sourceType?: VersionSourceType | "";
  feedbackFilter?: "all" | "with_feedback" | "without_feedback" | "explicit" | "implicit";
  reviewStatus?: ReviewStatus | "all" | "";
  confidence?: ConfidenceLevel | "all" | "";
  trainingAllowed?: boolean | "all";
  duplicateFilter?: "all" | "only_duplicate" | "exclude_duplicate";
  lengthRelation?: LengthRelation | "all" | "";
  query?: string;
  limit?: number;
  offset?: number;
}

export interface TrajectoryFilter {
  workId?: string;
  chapterId?: string;
  lifecycleState?: TrajectoryState | "all" | "";
  correlationStatus?: "all" | "correlated" | "needs_review" | "ambiguous" | "standalone";
  query?: string;
  limit?: number;
  offset?: number;
}

export interface ExportOptions {
  exportType: ExportType;
  format: ExportFormat;
  workId?: string;
  includeUnconfirmed?: boolean;
  includeWeakLabels?: boolean;
  includeExcluded?: boolean;
  includeDuplicates?: boolean;
  from?: string;
  to?: string;
}

export interface ExportPreviewResult {
  exportType: ExportType;
  format: ExportFormat;
  fields: string[];
  sampleCount: number;
  totalAvailable: number;
  excludedByDefault: number;
  textScope: string;
  privacyNotice: string;
  warnings: string[];
  determinismKey: string;
}

export interface ExportRunResult {
  exportId: string;
  filename: string;
  mimeType: string;
  content: string;
  sampleCount: number;
  sha256: string;
  determinismKey: string;
  exportedAt: string;
  warnings: string[];
}

export interface ExportHistoryView {
  id: string;
  exportType: ExportType;
  format: ExportFormat;
  workId: string | null;
  filename: string;
  sampleCount: number;
  includeUnconfirmed: boolean;
  includeWeakLabels: boolean;
  sha256: string;
  determinismKey: string;
  exportedAt: string;
}

// ---------- RPC Contracts ----------

export const RPC_METHODS = {
  OVERVIEW_GET: "overview.get",
  SETTINGS_GET: "settings.get",
  SETTINGS_SAVE: "settings.save",
  SETTINGS_WORK_AUTH: "settings.workAuth",
  HOST_AUTHORIZED_PROJECTS: "host.authorizedProjects",
  TRAJECTORIES_LIST: "trajectories.list",
  TRAJECTORIES_GET: "trajectories.get",
  IMPORT_SUGGEST: "import.suggest",
  IMPORT_START: "import.start",
  IMPORT_FROM_INKWELL: "import.fromInkwell",
  IMPORT_BATCHES: "import.batches",
  IMPORT_CANCEL: "import.cancel",
  IMPORT_RESUME: "import.resume",
  PAIRS_LIST: "pairs.list",
  PAIRS_GET: "pairs.get",
  PAIRS_REVIEW: "pairs.review",
  PAIRS_BATCH_EXCLUDE: "pairs.batchExclude",
  PAIRS_RESTORE: "pairs.restore",
  ANALYTICS_GET: "analytics.get",
  EXPORT_PREVIEW: "export.preview",
  EXPORT_RUN: "export.run",
  EXPORT_HISTORY: "export.history",
  DATA_DELETE_WORK: "data.deleteWork",
  DATA_WIPE_ALL: "data.wipeAll",
} as const;

export interface PairReviewInput {
  sampleId: string;
  reviewStatus: "confirmed" | "excluded" | "deferred" | "needs_review" | "pending";
  preferenceLabel?: PreferenceLabel;
  changeType?: ChangeType;
  trainingAllowed?: boolean;
  reviewNote?: string;
  excludeReason?: string;
  tags?: string[];
}

export interface AuthorLabRpcMap {
  "overview.get": {
    params: { workId?: string } | undefined;
    result: OverviewStats;
  };
  "settings.get": {
    params: undefined;
    result: PluginSettings;
  };
  "settings.save": {
    params: Partial<Pick<PluginSettings, "captureEnabled" | "paused" | "crossWorkSharing" | "defaultSourceType">>;
    result: PluginSettings;
  };
  "settings.workAuth": {
    params: {
      workId: string;
      workName?: string;
      allowHistoryImport?: boolean;
      allowLiveCapture?: boolean;
      allowTraining?: boolean;
    };
    result: PluginSettings;
  };
  "host.authorizedProjects": {
    params: undefined;
    result: {
      projects: Array<{
        id: string;
        name: string;
        read: boolean;
        subscribe: boolean;
        documents: string[];
      }>;
    };
  };
  "trajectories.list": {
    params: TrajectoryFilter | undefined;
    result: { items: TrajectoryView[]; total: number };
  };
  "trajectories.get": {
    params: { id: string };
    result: TrajectoryView | null;
  };
  "import.suggest": {
    params: { files: ImportFileInput[]; workId?: string; workName?: string };
    result: { items: ImportSuggestionItem[]; warnings: string[] };
  };
  "import.start": {
    params: { items: ImportStagingItem[]; workId?: string; workName?: string; maxItems?: number };
    result: { batch: ImportBatchView; warnings: string[] };
  };
  "import.fromInkwell": {
    params: {
      projectId: string;
      projectName?: string;
      paths: string[];
      sourceType?: VersionSourceType;
      authorConfirmed?: boolean;
      trainingAllowed?: boolean;
    };
    result: { batch: ImportBatchView; warnings: string[] };
  };
  "import.batches": {
    params: { workId?: string } | undefined;
    result: { items: ImportBatchView[] };
  };
  "import.cancel": {
    params: { batchId: string };
    result: { batch: ImportBatchView };
  };
  "import.resume": {
    params: { batchId: string; maxItems?: number };
    result: { batch: ImportBatchView; warnings: string[] };
  };
  "pairs.list": {
    params: PairFilter | undefined;
    result: { items: PreferencePairView[]; total: number };
  };
  "pairs.get": {
    params: { sampleId: string };
    result: PreferencePairView | null;
  };
  "pairs.review": {
    params: PairReviewInput;
    result: { pair: PreferencePairView };
  };
  "pairs.batchExclude": {
    params: { sampleIds: string[]; reason?: string };
    result: { updated: number };
  };
  "pairs.restore": {
    params: { sampleIds: string[] };
    result: { updated: number };
  };
  "analytics.get": {
    params: { workId?: string; from?: string; to?: string } | undefined;
    result: AnalyticsSummary;
  };
  "export.preview": {
    params: ExportOptions;
    result: ExportPreviewResult;
  };
  "export.run": {
    params: ExportOptions;
    result: ExportRunResult;
  };
  "export.history": {
    params: { workId?: string } | undefined;
    result: { items: ExportHistoryView[] };
  };
  "data.deleteWork": {
    params: { workId: string; confirm: true };
    result: { deleted: boolean; workId: string };
  };
  "data.wipeAll": {
    params: { confirm: true };
    result: { wiped: boolean };
  };
}
