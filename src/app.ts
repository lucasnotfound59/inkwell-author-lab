import {
  CHANGE_TYPES,
  CHANGE_TYPE_LABELS,
  LIFECYCLE_STATE_LABELS,
  PREFERENCE_LABEL_LABELS,
  REVIEW_STATUS_LABELS,
  RPC_METHODS,
  SOURCE_TYPE_LABELS,
  type AnalyticsSummary,
  type ChangeType,
  type ConfidenceLevel,
  type ExportFormat,
  type ExportHistoryView,
  type ExportOptions,
  type ExportPreviewResult,
  type ExportRunResult,
  type ExportType,
  type ImportBatchView,
  type ImportFileInput,
  type ImportStagingItem,
  type ImportSuggestionItem,
  type LengthRelation,
  type OverviewStats,
  type PairFilter,
  type PluginSettings,
  type PreferenceLabel,
  type PreferencePairView,
  type ReviewStatus,
  type TrajectoryFilter,
  type TrajectoryState,
  type TrajectoryView,
  type VersionSourceType,
} from "../shared/types.ts";
import {
  downloadFile,
  getHostContext,
  initBridge,
  isHostConnected,
  notify,
  pickFiles,
  rpc,
  type HostContext,
} from "./bridge.ts";
import {
  badge,
  batchStatusLabel,
  batchStatusTone,
  buildSelectOptions,
  changeTypeLabel,
  clearNode,
  confidenceLabel,
  confidenceTone,
  correlationLabel,
  eventTypeLabel,
  exportTypeLabel,
  formatPercent,
  formatTime,
  h,
  isValidChangeType,
  isValidPreferenceLabel,
  isValidSourceType,
  lengthRelationLabel,
  lifecycleLabel,
  outcomeLabel,
  preferenceLabelText,
  reviewStatusLabel,
  reviewStatusTone,
  sourceTypeLabel,
  stabilizationLabel,
  truncateText,
} from "./dom.ts";

type TabId = "overview" | "trajectories" | "history" | "pairs" | "settings";

interface AuthorizedProjectInfo {
  id: string;
  name: string;
  read: boolean;
  subscribe: boolean;
  documents: string[];
}

interface StagingEntry extends ImportStagingItem {
  // Extends ImportStagingItem with exact raw content retained for import.start
}

interface PairDraft {
  sampleId: string;
  changeType: ChangeType;
  preferenceLabel: PreferenceLabel;
  trainingAllowed: boolean;
  reviewNote: string;
  excludeReason: string;
}

interface AppState {
  tab: TabId;
  host: HostContext;
  loading: boolean;
  error: string | null;
  toast: { message: string; isError: boolean } | null;
  toastTimer: number | null;

  overview: OverviewStats | null;
  settings: PluginSettings | null;
  authorizedProjects: AuthorizedProjectInfo[];

  // Trajectories
  trajFilter: TrajectoryFilter;
  trajectories: TrajectoryView[];
  trajectoriesTotal: number;

  // History / Import
  stagingItems: StagingEntry[];
  stagingWarnings: string[];
  importWorkId: string;
  importWorkName: string;
  inkwellProjectId: string;
  inkwellSelectedPaths: Set<string>;
  inkwellSourceType: VersionSourceType;
  inkwellAuthorConfirmed: boolean;
  inkwellTrainingAllowed: boolean;
  importBatches: ImportBatchView[];
  importing: boolean;

  // Pairs
  pairFilter: PairFilter;
  pairs: PreferencePairView[];
  pairsTotal: number;
  selectedPairId: string | null;
  checkedPairIds: Set<string>;
  pairDraft: PairDraft | null;
  batchExcludeReason: string;

  // Export & Settings
  exportOptions: ExportOptions;
  exportPreview: ExportPreviewResult | null;
  exportHistory: ExportHistoryView[];
  exporting: boolean;
  confirmDeleteWorkId: string | null;
  confirmWipeAll: boolean;
}

const LAB_TABS: ReadonlyArray<{ id: TabId; label: string }> = [
  { id: "overview", label: "概览" },
  { id: "trajectories", label: "修改轨迹" },
  { id: "history", label: "历史版本" },
  { id: "pairs", label: "偏好数据" },
  { id: "settings", label: "设置与导出" },
];

const SOURCE_TYPE_OPTIONS: ReadonlyArray<{ value: VersionSourceType; label: string }> = [
  { value: "author_original", label: SOURCE_TYPE_LABELS.author_original },
  { value: "author_revision", label: SOURCE_TYPE_LABELS.author_revision },
  { value: "ai_assisted", label: SOURCE_TYPE_LABELS.ai_assisted },
  { value: "ai_unconfirmed", label: SOURCE_TYPE_LABELS.ai_unconfirmed },
  { value: "other_editor", label: SOURCE_TYPE_LABELS.other_editor },
  { value: "unknown", label: SOURCE_TYPE_LABELS.unknown },
];

const PREFERENCE_OPTIONS: ReadonlyArray<{ value: PreferenceLabel; label: string }> = [
  { value: "original_better", label: PREFERENCE_LABEL_LABELS.original_better },
  { value: "revised_better", label: PREFERENCE_LABEL_LABELS.revised_better },
  { value: "both_acceptable", label: PREFERENCE_LABEL_LABELS.both_acceptable },
  { value: "neither", label: PREFERENCE_LABEL_LABELS.neither },
  { value: "undecided", label: PREFERENCE_LABEL_LABELS.undecided },
];

const labState: AppState = {
  tab: "overview",
  host: getHostContext(),
  loading: false,
  error: null,
  toast: null,
  toastTimer: null,

  overview: null,
  settings: null,
  authorizedProjects: [],

  trajFilter: { limit: 40, offset: 0 },
  trajectories: [],
  trajectoriesTotal: 0,

  stagingItems: [],
  stagingWarnings: [],
  importWorkId: "",
  importWorkName: "",
  inkwellProjectId: "",
  inkwellSelectedPaths: new Set<string>(),
  inkwellSourceType: "author_revision",
  inkwellAuthorConfirmed: false,
  inkwellTrainingAllowed: false,
  importBatches: [],
  importing: false,

  pairFilter: { limit: 50, offset: 0, duplicateFilter: "all", reviewStatus: "all" },
  pairs: [],
  pairsTotal: 0,
  selectedPairId: null,
  checkedPairIds: new Set<string>(),
  pairDraft: null,
  batchExcludeReason: "",

  exportOptions: {
    exportType: "preference_pairs",
    format: "jsonl",
    includeUnconfirmed: false,
    includeWeakLabels: false,
    includeExcluded: false,
    includeDuplicates: false,
  },
  exportPreview: null,
  exportHistory: [],
  exporting: false,
  confirmDeleteWorkId: null,
  confirmWipeAll: false,
};

let labRootEl: HTMLElement | null = null;
let labMainEl: HTMLElement | null = null;

function showToast(message: string, isError = false): void {
  labState.toast = { message, isError };
  if (labState.toastTimer !== null) {
    window.clearTimeout(labState.toastTimer);
  }
  labState.toastTimer = window.setTimeout(() => {
    labState.toast = null;
    labState.toastTimer = null;
    renderToast();
  }, 3600);
  renderToast();
  if (!isError) {
    notify(message);
  }
}

function renderToast(): void {
  const existing = document.getElementById("lab-toast-node");
  if (existing) existing.remove();
  if (!labState.toast) return;
  const node = h(
    "div",
    {
      id: "lab-toast-node",
      className: labState.toast.isError ? "toast error" : "toast",
      role: "status",
    },
    labState.toast.message
  );
  document.body.appendChild(node);
}

function errorMessageOf(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function collectKnownWorks(): Array<{ workId: string; workName: string }> {
  const map = new Map<string, string>();
  if (labState.overview) {
    for (const w of labState.overview.works) {
      map.set(w.workId, w.workName || w.workId);
    }
  }
  if (labState.settings) {
    for (const w of Object.values(labState.settings.works)) {
      if (!map.has(w.workId)) map.set(w.workId, w.workName || w.workId);
    }
  }
  for (const p of labState.authorizedProjects) {
    if (!map.has(p.id)) map.set(p.id, p.name || p.id);
  }
  if (labState.host.projectId && !map.has(labState.host.projectId)) {
    map.set(labState.host.projectId, labState.host.projectName || labState.host.projectId);
  }
  return Array.from(map.entries()).map(([workId, workName]) => ({ workId, workName }));
}

function syncPairDraft(pair: PreferencePairView | null): void {
  if (!pair) {
    labState.pairDraft = null;
    return;
  }
  labState.pairDraft = {
    sampleId: pair.sampleId,
    changeType: pair.changeType,
    preferenceLabel: pair.preferenceLabel,
    trainingAllowed: pair.trainingAllowed,
    reviewNote: pair.reviewNote,
    excludeReason: pair.excludeReason,
  };
}

async function refreshOverviewAndSettings(): Promise<void> {
  const [overview, settings, authRes] = await Promise.all([
    rpc<OverviewStats>(RPC_METHODS.OVERVIEW_GET, {}),
    rpc<PluginSettings>(RPC_METHODS.SETTINGS_GET, undefined),
    rpc<{ projects: AuthorizedProjectInfo[] }>(RPC_METHODS.HOST_AUTHORIZED_PROJECTS, undefined).catch(() => ({
      projects: [] as AuthorizedProjectInfo[],
    })),
  ]);
  labState.overview = overview;
  labState.settings = settings;
  labState.authorizedProjects = authRes.projects;
  if (!labState.inkwellProjectId && authRes.projects.length > 0) {
    labState.inkwellProjectId = authRes.projects[0].id;
  }
  if (!labState.importWorkId && labState.host.projectId) {
    labState.importWorkId = labState.host.projectId;
    labState.importWorkName = labState.host.projectName ?? labState.host.projectId;
  }
}

async function refreshTrajectories(): Promise<void> {
  const res = await rpc<{ items: TrajectoryView[]; total: number }>(
    RPC_METHODS.TRAJECTORIES_LIST,
    labState.trajFilter
  );
  labState.trajectories = res.items;
  labState.trajectoriesTotal = res.total;
}

async function refreshImportBatches(): Promise<void> {
  const res = await rpc<{ items: ImportBatchView[] }>(RPC_METHODS.IMPORT_BATCHES, {});
  labState.importBatches = res.items;
}

async function refreshPairs(): Promise<void> {
  const res = await rpc<{ items: PreferencePairView[]; total: number }>(
    RPC_METHODS.PAIRS_LIST,
    labState.pairFilter
  );
  labState.pairs = res.items;
  labState.pairsTotal = res.total;
  const stillExists = res.items.find((p) => p.sampleId === labState.selectedPairId) ?? res.items[0] ?? null;
  labState.selectedPairId = stillExists ? stillExists.sampleId : null;
  syncPairDraft(stillExists);
  const validIds = new Set(res.items.map((p) => p.sampleId));
  for (const id of Array.from(labState.checkedPairIds)) {
    if (!validIds.has(id)) labState.checkedPairIds.delete(id);
  }
}

async function refreshExportHistory(): Promise<void> {
  const res = await rpc<{ items: ExportHistoryView[] }>(RPC_METHODS.EXPORT_HISTORY, {});
  labState.exportHistory = res.items;
}

async function loadTabData(tab: TabId): Promise<void> {
  if (!isHostConnected()) return;
  labState.loading = true;
  labState.error = null;
  renderApp();
  try {
    await refreshOverviewAndSettings();
    if (tab === "trajectories") {
      await refreshTrajectories();
    } else if (tab === "history") {
      await refreshImportBatches();
    } else if (tab === "pairs") {
      await refreshPairs();
    } else if (tab === "settings") {
      await refreshExportHistory();
    }
  } catch (err) {
    labState.error = errorMessageOf(err);
  } finally {
    labState.loading = false;
    renderApp();
  }
}

function switchTab(tab: TabId): void {
  if (labState.tab === tab) return;
  labState.tab = tab;
  if (labMainEl) labMainEl.scrollTop = 0;
  void loadTabData(tab);
}

// ---------- Rendering Helpers ----------

function renderBreakdownCard(
  title: string,
  subtitle: string,
  rows: ReadonlyArray<{ label: string; count: number; total: number; tone?: "accent" | "muted" | "warn" | "danger"; display?: string }>
): HTMLElement {
  const list = h("div", { className: "breakdown-list" });
  if (rows.length === 0) {
    list.appendChild(h("div", { className: "muted" }, "暂无统计数据。"));
  } else {
    for (const row of rows) {
      const ratio = row.total > 0 ? Math.min(1, Math.max(0, row.count / row.total)) : 0;
      const pct = Math.round(ratio * 1000) / 10;
      const fill = h("div", {
        className: row.tone ? `bar-fill ${row.tone}` : "bar-fill",
      });
      fill.style.width = `${pct}%`;
      const valText = row.display ?? `${row.count} (${pct}%)`;
      list.appendChild(
        h(
          "div",
          { className: "breakdown-row" },
          h("span", { className: "breakdown-label", title: row.label }, row.label),
          h("div", { className: "bar-track" }, fill),
          h("span", { className: "breakdown-val" }, valText)
        )
      );
    }
  }
  return h(
    "section",
    { className: "card" },
    h("div", { className: "card-head" }, h("h3", null, title)),
    subtitle ? h("p", { className: "card-desc" }, subtitle) : null,
    list
  );
}

function buildQualityRows(analytics: AnalyticsSummary): ReadonlyArray<{
  label: string;
  count: number;
  total: number;
  tone: "accent" | "muted" | "warn" | "danger";
  display: string;
}> {
  return [
    {
      label: "AI 参与比例",
      count: analytics.aiParticipationRatio,
      total: 1,
      tone: "accent",
      display: formatPercent(analytics.aiParticipationRatio),
    },
    {
      label: "明确反馈比例",
      count: analytics.explicitFeedbackRatio,
      total: 1,
      tone: "accent",
      display: formatPercent(analytics.explicitFeedbackRatio),
    },
    {
      label: "仅隐式信号比例",
      count: analytics.implicitOnlyRatio,
      total: 1,
      tone: analytics.implicitOnlyRatio > 0.6 ? "warn" : "muted",
      display: formatPercent(analytics.implicitOnlyRatio),
    },
    {
      label: "作者确认率",
      count: analytics.confirmedRate,
      total: 1,
      tone: "accent",
      display: formatPercent(analytics.confirmedRate),
    },
    {
      label: "重复样本率",
      count: analytics.duplicateRate,
      total: 1,
      tone: analytics.duplicateRate > 0.25 ? "warn" : "muted",
      display: formatPercent(analytics.duplicateRate),
    },
    {
      label: "低可信度占比",
      count: analytics.lowConfidenceRate,
      total: 1,
      tone: analytics.lowConfidenceRate > 0.3 ? "danger" : "muted",
      display: formatPercent(analytics.lowConfidenceRate),
    },
  ];
}

// ---------- Page 1: Overview ----------

function renderOverviewPage(): HTMLElement {
  const container = h("div", { className: "lab-container" });
  const ov = labState.overview;
  if (!ov) {
    container.appendChild(h("div", { className: "empty-state" }, "暂未获取到统计概览。"));
    return container;
  }

  const currentWorkAuth = labState.host.projectId ? ov.settings.works[labState.host.projectId] : undefined;
  const captureBadge = ov.settings.captureEnabled
    ? ov.settings.paused
      ? badge("采集已暂停", "warn")
      : badge("采集已开启", "good")
    : badge("采集已关闭（默认）", "muted");
  const workAuthText = !labState.host.projectId
    ? "未打开作品"
    : currentWorkAuth
      ? `历史导入${currentWorkAuth.allowHistoryImport ? "✓" : "×"} / 实时采集${currentWorkAuth.allowLiveCapture ? "✓" : "×"} / 训练授权${currentWorkAuth.allowTraining ? "✓" : "×"}`
      : "当前作品尚未授权";

  container.appendChild(
    h(
      "div",
      { className: "status-strip" },
      h(
        "div",
        { className: "status-items" },
        h("span", null, "总采集开关：", captureBadge),
        h("span", null, "暂停状态：", ov.settings.paused ? badge("已暂停", "warn") : badge("运行中", "good")),
        h("span", null, `当前作品：${workAuthText}`)
      ),
      h(
        "button",
        {
          type: "button",
          className: "quiet small",
          onClick: () => switchTab("settings"),
        },
        "前往设置与导出"
      )
    )
  );

  if (ov.analytics.warnings.length > 0) {
    const ul = h("ul", { className: "banner-list" });
    for (const w of ov.analytics.warnings) {
      ul.appendChild(h("li", null, w));
    }
    container.appendChild(
      h(
        "div",
        { className: "banner warn", role: "alert" },
        h("div", null, h("strong", null, "潜在数据偏差提示"), ul)
      )
    );
  }

  if (!ov.storageAvailable) {
    container.appendChild(
      h(
        "div",
        { className: "banner error" },
        "未获得 plugin.storage 权限，无法读写本地 SQLite 数据库。请在 Inkwell 插件管理中确认存储权限。"
      )
    );
  }

  const statDefs: ReadonlyArray<{ label: string; value: number; sub: string; accent?: boolean }> = [
    { label: "已导入作品", value: ov.worksCount, sub: `含 ${ov.documentsCount} 份文档` },
    { label: "已分析章节", value: ov.chaptersCount, sub: `共 ${ov.versionsCount} 个版本` },
    { label: "原始修改事件", value: ov.rawEventsCount, sub: `${ov.trajectoriesCount} 条修改轨迹` },
    { label: "候选偏好对", value: ov.candidatePairsCount, sub: `重复 ${ov.duplicateCount} 条` },
    { label: "作者明确确认", value: ov.confirmedPairsCount, sub: `确认率 ${formatPercent(ov.analytics.confirmedRate)}`, accent: true },
    { label: "待核对", value: ov.needsReviewCount, sub: "需人工判断或补标签" },
    { label: "已排除", value: ov.excludedCount, sub: "默认不进入导出" },
    { label: "可用于训练的数据", value: ov.trainingEligibleCount, sub: "已确认 + 已授权 + 非重复", accent: true },
  ];

  const statGrid = h("div", { className: "stat-grid" });
  for (const s of statDefs) {
    statGrid.appendChild(
      h(
        "div",
        { className: s.accent ? "stat-card accent" : "stat-card" },
        h("span", { className: "stat-label" }, s.label),
        h("span", { className: "stat-value" }, String(s.value)),
        h("span", { className: "stat-sub" }, s.sub)
      )
    );
  }
  container.appendChild(statGrid);

  const lenDist = ov.analytics.lengthDistribution;
  const lenTotal = lenDist.longer + lenDist.shorter + lenDist.equal;
  const lenRows = [
    { label: "变长", count: lenDist.longer, total: lenTotal, tone: "accent" as const },
    { label: "变短", count: lenDist.shorter, total: lenTotal, tone: "warn" as const },
    { label: "等长", count: lenDist.equal, total: lenTotal, tone: "muted" as const },
  ];

  const outcomeEntries = Object.entries(ov.analytics.outcomeDistribution).sort((a, b) => b[1] - a[1]);
  const outcomeTotal = outcomeEntries.reduce((sum, [, n]) => sum + n, 0);
  const outcomeRows = outcomeEntries.map(([key, count]) => ({
    label: outcomeLabel(key),
    count,
    total: outcomeTotal,
    tone: (key.includes("conflict") || key.includes("invalid")
      ? "danger"
      : key.includes("undo") || key.includes("reject")
        ? "warn"
        : "accent") as "accent" | "warn" | "danger",
  }));

  const changeTotal = ov.analytics.changeTypeDistribution.reduce((sum, item) => sum + item.count, 0);
  const changeRows = ov.analytics.changeTypeDistribution.map((item) => ({
    label: item.label || changeTypeLabel(item.changeType),
    count: item.count,
    total: changeTotal,
    tone: "accent" as const,
  }));

  const chapterTotal = ov.analytics.chapterDistribution.reduce((sum, item) => sum + item.count, 0);
  const chapterRows = ov.analytics.chapterDistribution.slice(0, 12).map((item) => ({
    label: `${item.workName} · ${item.chapterTitle}`,
    count: item.count,
    total: chapterTotal,
    tone: "muted" as const,
  }));

  const sourceTotal = ov.analytics.sourceDistribution.reduce((sum, item) => sum + item.count, 0);
  const sourceRows = ov.analytics.sourceDistribution.map((item) => ({
    label: item.label || sourceTypeLabel(item.sourceType),
    count: item.count,
    total: sourceTotal,
    tone: "accent" as const,
  }));

  container.appendChild(
    h(
      "div",
      { className: "two-col" },
      renderBreakdownCard(
        "篇幅变化分布",
        "统计修改后相对原文变长、变短、等长的样本比例，便于发现长度偏差。",
        lenRows
      ),
      renderBreakdownCard(
        "接受 / 拒绝 / 撤销 / 冲突分布",
        "来自真实修改轨迹的状态统计，不包含任何虚构指标。",
        outcomeRows
      )
    )
  );

  container.appendChild(
    h(
      "div",
      { className: "two-col" },
      renderBreakdownCard(
        "数据质量指标",
        "仅反映当前本地数据库内的真实采样结构与人工确认进度。",
        buildQualityRows(ov.analytics)
      ),
      renderBreakdownCard("修改类型分布", "覆盖 13 类文本修改分类。", changeRows)
    )
  );

  container.appendChild(
    h(
      "div",
      { className: "two-col" },
      renderBreakdownCard("来源分布", "按版本/编辑来源统计候选偏好对。", sourceRows),
      renderBreakdownCard("章节分布（前 12 章）", "检查样本是否过度集中在少数章节。", chapterRows)
    )
  );

  container.appendChild(
    h(
      "div",
      { className: "banner" },
      "说明：Author Lab 当前版本仅负责本地数据采集、版本比对、人工核对与规范化导出，不包含模型训练、准确率评估或学习曲线。"
    )
  );

  return container;
}

// ---------- Page 2: Trajectories ----------

function renderTrajectoriesPage(): HTMLElement {
  const container = h("div", { className: "lab-container" });
  const works = collectKnownWorks();

  const filterBar = h("div", { className: "filter-bar" });
  filterBar.appendChild(
    h(
      "label",
      { className: "filter-field" },
      "作品",
      buildSelectOptions(
        [{ value: "", label: "全部作品" }, ...works.map((w) => ({ value: w.workId, label: w.workName }))],
        labState.trajFilter.workId ?? "",
        (val) => {
          labState.trajFilter.workId = val || undefined;
          labState.trajFilter.offset = 0;
        },
        "按作品筛选轨迹"
      )
    )
  );
  filterBar.appendChild(
    h(
      "label",
      { className: "filter-field" },
      "章节 ID / 关键词",
      h("input", {
        type: "text",
        placeholder: "例如 ch-01",
        value: labState.trajFilter.chapterId ?? "",
        onInput: (ev) => {
          labState.trajFilter.chapterId = (ev.target as HTMLInputElement).value.trim() || undefined;
        },
      })
    )
  );
  filterBar.appendChild(
    h(
      "label",
      { className: "filter-field" },
      "生命周期状态",
      buildSelectOptions(
        [
          { value: "", label: "全部状态" },
          ...Object.entries(LIFECYCLE_STATE_LABELS).map(([k, v]) => ({ value: k, label: v })),
        ],
        labState.trajFilter.lifecycleState ?? "",
        (val) => {
          labState.trajFilter.lifecycleState = (val || undefined) as TrajectoryState | undefined;
          labState.trajFilter.offset = 0;
        },
        "按状态筛选轨迹"
      )
    )
  );
  filterBar.appendChild(
    h(
      "label",
      { className: "filter-field" },
      "关联状态",
      buildSelectOptions(
        [
          { value: "all", label: "全部" },
          { value: "correlated", label: "已关联" },
          { value: "needs_review", label: "待人工核对" },
          { value: "ambiguous", label: "存在歧义" },
          { value: "standalone", label: "独立事件" },
        ],
        labState.trajFilter.correlationStatus ?? "all",
        (val) => {
          labState.trajFilter.correlationStatus = val as TrajectoryFilter["correlationStatus"];
          labState.trajFilter.offset = 0;
        },
        "按关联状态筛选"
      )
    )
  );
  filterBar.appendChild(
    h(
      "label",
      { className: "filter-field grow" },
      "搜索正文 / 备注",
      h("input", {
        type: "search",
        placeholder: "搜索原文、建议或最终文本…",
        value: labState.trajFilter.query ?? "",
        onInput: (ev) => {
          labState.trajFilter.query = (ev.target as HTMLInputElement).value;
        },
        onKeyDown: (ev) => {
          if (ev.key === "Enter") {
            labState.trajFilter.offset = 0;
            void runRefreshTrajectories();
          }
        },
      })
    )
  );
  filterBar.appendChild(
    h(
      "div",
      { className: "filter-actions" },
      h(
        "button",
        {
          type: "button",
          className: "primary small",
          onClick: () => {
            labState.trajFilter.offset = 0;
            void runRefreshTrajectories();
          },
        },
        "筛选"
      ),
      h(
        "button",
        {
          type: "button",
          className: "quiet small",
          onClick: () => {
            labState.trajFilter = { limit: 40, offset: 0 };
            void runRefreshTrajectories();
          },
        },
        "重置"
      )
    )
  );
  container.appendChild(filterBar);

  if (labState.trajectories.length === 0) {
    container.appendChild(
      h(
        "div",
        { className: "empty-state" },
        "暂无匹配的修改轨迹。请确认已在“设置与导出”中开启总采集开关及对应作品的“未来编辑采集”授权，或先在“历史版本”导入数据。"
      )
    );
    return container;
  }

  container.appendChild(
    h("div", { className: "muted" }, `共 ${labState.trajectoriesTotal} 条轨迹，当前显示 ${labState.trajectories.length} 条。`)
  );

  const list = h("div", { className: "trajectory-list" });
  for (const traj of labState.trajectories) {
    const compare = h("div", { className: "prose-compare" });
    compare.appendChild(
      h(
        "div",
        { className: "prose-box deleted" },
        h("span", { className: "prose-label" }, "原文"),
        h("div", { className: "prose-text" }, traj.originalText || "（空）")
      )
    );
    if (traj.proposedText) {
      compare.appendChild(
        h(
          "div",
          { className: "prose-box" },
          h("span", { className: "prose-label" }, traj.provider ? `AI 建议（${traj.provider}${traj.model ? ` · ${traj.model}` : ""}）` : "AI 建议"),
          h("div", { className: "prose-text" }, traj.proposedText)
        )
      );
    }
    compare.appendChild(
      h(
        "div",
        { className: "prose-box added" },
        h("span", { className: "prose-label" }, "作者最终版本"),
        h("div", { className: "prose-text" }, traj.finalText || "（空）")
      )
    );

    const timeline = h("div", { className: "timeline" });
    for (const ev of traj.events) {
      timeline.appendChild(
        h(
          "div",
          { className: "timeline-item" },
          h("span", { className: "timeline-time" }, formatTime(ev.createdAt)),
          badge(eventTypeLabel(ev.eventType), "accent"),
          ev.stateBefore ? h("span", { className: "muted" }, `${lifecycleLabel(ev.stateBefore)} → ${lifecycleLabel(ev.stateAfter)}`) : h("span", { className: "muted" }, lifecycleLabel(ev.stateAfter)),
          ev.basis ? h("span", { className: "muted" }, `依据：${ev.basis}`) : null,
          badge(confidenceLabel(ev.confidence), confidenceTone(ev.confidence)),
          ev.reason ? h("span", { className: "muted" }, `备注：${ev.reason}`) : null
        )
      );
    }

    const feedbackNodes: HTMLElement[] = [];
    for (const fb of traj.feedback) {
      const strip = h("div", { className: "feedback-strip" }, h("strong", null, "建议反馈："));
      for (const tag of fb.tags) {
        strip.appendChild(badge(tag, "warn"));
      }
      if (fb.note) {
        strip.appendChild(h("span", null, fb.note));
      }
      strip.appendChild(h("span", { className: "timeline-time" }, formatTime(fb.createdAt)));
      feedbackNodes.push(strip);
    }

    list.appendChild(
      h(
        "article",
        { className: "traj-card" },
        h(
          "div",
          { className: "traj-head" },
          h(
            "div",
            { className: "traj-meta" },
            h("strong", null, `${traj.workName} · ${traj.chapterTitle}`),
            h("span", { className: "mono" }, traj.docPath),
            badge(lifecycleLabel(traj.lifecycleState), "accent"),
            badge(changeTypeLabel(traj.changeType), "neutral")
          ),
          h(
            "div",
            { className: "traj-meta" },
            badge(`关联：${correlationLabel(traj.correlationStatus)}`, traj.correlationStatus === "correlated" ? "good" : "warn"),
            badge(`对齐${confidenceLabel(traj.alignmentConfidence)}`, confidenceTone(traj.alignmentConfidence)),
            badge(`稳定：${stabilizationLabel(traj.stabilizationBasis)}（${confidenceLabel(traj.stabilizationConfidence)}）`, confidenceTone(traj.stabilizationConfidence))
          )
        ),
        traj.contextBefore || traj.contextAfter
          ? h(
              "div",
              { className: "prose-context" },
              `${traj.contextBefore ? `前文：${traj.contextBefore}` : ""}${traj.contextBefore && traj.contextAfter ? "  |  " : ""}${traj.contextAfter ? `后文：${traj.contextAfter}` : ""}`
            )
          : null,
        compare,
        traj.events.length > 0 ? timeline : null,
        ...feedbackNodes,
        h(
          "div",
          { className: "traj-meta" },
          h("span", null, `来源：${sourceTypeLabel(traj.sourceType)}`),
          h("span", null, `开始：${formatTime(traj.startedAt)}`),
          h("span", null, `更新：${formatTime(traj.updatedAt)}`),
          h("span", { className: "mono" }, `group: ${traj.groupId.slice(0, 10)}`)
        )
      )
    );
  }
  container.appendChild(list);

  return container;
}

async function runRefreshTrajectories(): Promise<void> {
  try {
    await refreshTrajectories();
    renderApp();
  } catch (err) {
    showToast(errorMessageOf(err), true);
  }
}

// ---------- Page 3: History / Import ----------

async function handlePickHistoryFiles(): Promise<void> {
  try {
    const picked = await pickFiles(".docx,.md,.markdown,.txt", true);
    if (picked.length === 0) return;
    const files: ImportFileInput[] = picked.map((f) => ({
      name: f.name,
      size: f.size,
      lastModified: f.lastModified,
      mimeType: f.mimeType,
      encoding: f.encoding,
      content: f.content,
    }));
    const suggested = await rpc<{ items: ImportSuggestionItem[]; warnings: string[] }>(
      RPC_METHODS.IMPORT_SUGGEST,
      {
        files,
        workId: labState.importWorkId || undefined,
        workName: labState.importWorkName || undefined,
      }
    );
    const byName = new Map<string, ImportFileInput>();
    for (const f of files) {
      byName.set(f.name, f);
    }
    labState.stagingWarnings = suggested.warnings;
    labState.stagingItems = suggested.items.map((item, idx) => {
      const orig = byName.get(item.fileName) ?? files[idx];
      return {
        ...item,
        encoding: orig ? orig.encoding : "utf8",
        content: orig ? orig.content : "",
      };
    });
    renderApp();
    showToast(`已读取 ${suggested.items.length} 个文件，请检查暂存表后确认导入。`);
  } catch (err) {
    showToast(errorMessageOf(err), true);
  }
}

async function handleStartFileImport(): Promise<void> {
  if (labState.stagingItems.length === 0) return;
  labState.importing = true;
  renderApp();
  try {
    const res = await rpc<{ batch: ImportBatchView; warnings: string[] }>(RPC_METHODS.IMPORT_START, {
      items: labState.stagingItems,
      workId: labState.importWorkId || undefined,
      workName: labState.importWorkName || undefined,
    });
    labState.stagingItems = [];
    labState.stagingWarnings = res.warnings;
    await Promise.all([refreshImportBatches(), refreshOverviewAndSettings()]);
    showToast(`导入完成：处理 ${res.batch.processedItems}/${res.batch.totalItems}，生成 ${res.batch.pairsCreated} 条候选偏好对。`);
  } catch (err) {
    showToast(errorMessageOf(err), true);
  } finally {
    labState.importing = false;
    renderApp();
  }
}

async function handleImportFromInkwell(): Promise<void> {
  const project = labState.authorizedProjects.find((p) => p.id === labState.inkwellProjectId);
  const paths = Array.from(labState.inkwellSelectedPaths);
  if (!project || paths.length === 0) {
    showToast("请先选择已授权作品及至少一个章节文档。", true);
    return;
  }
  labState.importing = true;
  renderApp();
  try {
    const res = await rpc<{ batch: ImportBatchView; warnings: string[] }>(RPC_METHODS.IMPORT_FROM_INKWELL, {
      projectId: project.id,
      projectName: project.name,
      paths,
      sourceType: labState.inkwellSourceType,
      authorConfirmed: labState.inkwellAuthorConfirmed,
      trainingAllowed: labState.inkwellTrainingAllowed,
    });
    labState.inkwellSelectedPaths.clear();
    await Promise.all([refreshImportBatches(), refreshOverviewAndSettings()]);
    showToast(`Inkwell 历史导入完成：生成 ${res.batch.pairsCreated} 条候选偏好对。`);
  } catch (err) {
    showToast(errorMessageOf(err), true);
  } finally {
    labState.importing = false;
    renderApp();
  }
}

async function handleCancelBatch(batchId: string): Promise<void> {
  try {
    await rpc<{ batch: ImportBatchView }>(RPC_METHODS.IMPORT_CANCEL, { batchId });
    await refreshImportBatches();
    renderApp();
    showToast("已取消导入批次。");
  } catch (err) {
    showToast(errorMessageOf(err), true);
  }
}

async function handleResumeBatch(batchId: string): Promise<void> {
  try {
    const res = await rpc<{ batch: ImportBatchView; warnings: string[] }>(RPC_METHODS.IMPORT_RESUME, {
      batchId,
    });
    await Promise.all([refreshImportBatches(), refreshOverviewAndSettings()]);
    renderApp();
    showToast(`已继续导入：当前进度 ${res.batch.processedItems}/${res.batch.totalItems}。`);
  } catch (err) {
    showToast(errorMessageOf(err), true);
  }
}

function renderHistoryPage(): HTMLElement {
  const container = h("div", { className: "lab-container" });

  // Section 1: Read-only multi-file import
  const fileCard = h("section", { className: "card" });
  fileCard.appendChild(
    h(
      "div",
      { className: "card-head" },
      h("h2", null, "从本地文件只读导入（DOCX / Markdown / TXT）"),
      h(
        "button",
        {
          type: "button",
          className: "primary",
          disabled: labState.importing,
          onClick: () => void handlePickHistoryFiles(),
        },
        "选择历史版本文件"
      )
    )
  );
  fileCard.appendChild(
    h(
      "p",
      { className: "card-desc" },
      "文件仅以只读方式读取，绝不会修改或覆盖原始稿件。导入前可在下方暂存表中修正作品名、章节、版本顺序及来源归属。"
    )
  );

  if (labState.stagingWarnings.length > 0) {
    const ul = h("ul", { className: "banner-list" });
    for (const w of labState.stagingWarnings) ul.appendChild(h("li", null, w));
    fileCard.appendChild(h("div", { className: "banner warn" }, h("div", null, h("strong", null, "导入提示"), ul)));
  }

  if (labState.stagingItems.length > 0) {
    const table = h("table");
    table.appendChild(
      h(
        "thead",
        null,
        h(
          "tr",
          null,
          h("th", null, "文件 / 信息"),
          h("th", null, "作品名称"),
          h("th", null, "章节标题"),
          h("th", null, "版本名称"),
          h("th", null, "顺序"),
          h("th", null, "版本来源"),
          h("th", null, "作者确认"),
          h("th", null, "训练授权"),
          h("th", null, "操作")
        )
      )
    );
    const tbody = h("tbody");
    labState.stagingItems.forEach((item, index) => {
      const tr = h("tr");
      const metaBadges = h(
        "div",
        { className: "stack" },
        h("strong", null, item.fileName),
        h(
          "div",
          { className: "row" },
          badge(item.fileFormat.toUpperCase(), "neutral"),
          h("span", { className: "muted" }, `${item.charCount} 字`),
          item.duplicateInDb ? badge("库中已存在", "warn") : null
        )
      );
      if (item.warnings.length > 0) {
        metaBadges.appendChild(h("small", { className: "muted" }, item.warnings.join("；")));
      }

      tr.appendChild(h("td", null, metaBadges));
      tr.appendChild(
        h(
          "td",
          null,
          h("input", {
            type: "text",
            value: item.workName,
            ariaLabel: `作品名称 ${item.fileName}`,
            onInput: (ev) => {
              item.workName = (ev.target as HTMLInputElement).value;
            },
          })
        )
      );
      tr.appendChild(
        h(
          "td",
          null,
          h("input", {
            type: "text",
            value: item.chapterTitle,
            ariaLabel: `章节标题 ${item.fileName}`,
            onInput: (ev) => {
              item.chapterTitle = (ev.target as HTMLInputElement).value;
            },
          })
        )
      );
      tr.appendChild(
        h(
          "td",
          null,
          h("input", {
            type: "text",
            value: item.versionLabel,
            ariaLabel: `版本名称 ${item.fileName}`,
            onInput: (ev) => {
              item.versionLabel = (ev.target as HTMLInputElement).value;
            },
          })
        )
      );
      tr.appendChild(
        h(
          "td",
          null,
          h("input", {
            type: "number",
            min: 1,
            value: item.versionOrder,
            ariaLabel: `版本顺序 ${item.fileName}`,
            onInput: (ev) => {
              const num = Number((ev.target as HTMLInputElement).value);
              if (Number.isFinite(num) && num >= 1) item.versionOrder = Math.floor(num);
            },
          })
        )
      );
      tr.appendChild(
        h(
          "td",
          null,
          buildSelectOptions(
            SOURCE_TYPE_OPTIONS,
            item.sourceType,
            (val) => {
              if (isValidSourceType(val)) item.sourceType = val;
            },
            `版本来源 ${item.fileName}`
          )
        )
      );
      tr.appendChild(
        h(
          "td",
          null,
          h("input", {
            type: "checkbox",
            checked: item.authorConfirmed,
            ariaLabel: `已由作者确认 ${item.fileName}`,
            onChange: (ev) => {
              item.authorConfirmed = (ev.target as HTMLInputElement).checked;
            },
          })
        )
      );
      tr.appendChild(
        h(
          "td",
          null,
          h("input", {
            type: "checkbox",
            checked: item.trainingAllowed,
            ariaLabel: `允许用于未来训练 ${item.fileName}`,
            onChange: (ev) => {
              item.trainingAllowed = (ev.target as HTMLInputElement).checked;
            },
          })
        )
      );
      tr.appendChild(
        h(
          "td",
          null,
          h(
            "button",
            {
              type: "button",
              className: "text-btn small",
              onClick: () => {
                labState.stagingItems.splice(index, 1);
                renderApp();
              },
            },
            "移除"
          )
        )
      );
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    fileCard.appendChild(h("div", { className: "table-wrap" }, table));
    fileCard.appendChild(
      h(
        "div",
        { className: "row between" },
        h("span", { className: "muted" }, `暂存 ${labState.stagingItems.length} 个文件，确认无误后开始比对与导入。`),
        h(
          "div",
          { className: "row" },
          h(
            "button",
            {
              type: "button",
              className: "quiet small",
              disabled: labState.importing,
              onClick: () => {
                labState.stagingItems = [];
                labState.stagingWarnings = [];
                renderApp();
              },
            },
            "清空暂存"
          ),
          h(
            "button",
            {
              type: "button",
              className: "primary small",
              disabled: labState.importing,
              onClick: () => void handleStartFileImport(),
            },
            labState.importing ? "正在导入…" : "开始导入"
          )
        )
      )
    );
  }
  container.appendChild(fileCard);

  // Section 2: Import from Inkwell history
  const inkwellCard = h("section", { className: "card" });
  inkwellCard.appendChild(h("div", { className: "card-head" }, h("h2", null, "从 Inkwell 历史版本导入")));
  const readableProjects = labState.authorizedProjects.filter((p) => p.read);
  if (readableProjects.length === 0) {
    inkwellCard.appendChild(
      h(
        "div",
        { className: "empty-state" },
        "暂无已授权读取的 Inkwell 作品。请先在 Inkwell“设置 → 插件管理 → Author Lab”中为目标作品勾选“允许读取当前作品”。"
      )
    );
  } else {
    const selectedProject =
      readableProjects.find((p) => p.id === labState.inkwellProjectId) ?? readableProjects[0];
    if (selectedProject.id !== labState.inkwellProjectId) {
      labState.inkwellProjectId = selectedProject.id;
    }

    const controls = h(
      "div",
      { className: "filter-bar" },
      h(
        "label",
        { className: "filter-field grow" },
        "已授权作品",
        buildSelectOptions(
          readableProjects.map((p) => ({ value: p.id, label: `${p.name}（${p.documents.length} 份文档）` })),
          selectedProject.id,
          (val) => {
            labState.inkwellProjectId = val;
            labState.inkwellSelectedPaths.clear();
            renderApp();
          },
          "选择已授权作品"
        )
      ),
      h(
        "label",
        { className: "filter-field" },
        "版本来源标记",
        buildSelectOptions(
          SOURCE_TYPE_OPTIONS,
          labState.inkwellSourceType,
          (val) => {
            if (isValidSourceType(val)) labState.inkwellSourceType = val;
          },
          "Inkwell 历史版本来源"
        )
      ),
      h(
        "label",
        { className: "check-label" },
        h("input", {
          type: "checkbox",
          checked: labState.inkwellAuthorConfirmed,
          onChange: (ev) => {
            labState.inkwellAuthorConfirmed = (ev.target as HTMLInputElement).checked;
          },
        }),
        "已由作者确认"
      ),
      h(
        "label",
        { className: "check-label" },
        h("input", {
          type: "checkbox",
          checked: labState.inkwellTrainingAllowed,
          onChange: (ev) => {
            labState.inkwellTrainingAllowed = (ev.target as HTMLInputElement).checked;
          },
        }),
        "允许用于未来训练"
      )
    );
    inkwellCard.appendChild(controls);

    if (selectedProject.documents.length === 0) {
      inkwellCard.appendChild(h("p", { className: "card-desc" }, "该作品下暂无可读取文档。"));
    } else {
      const docWrap = h("div", { className: "stack" });
      docWrap.appendChild(
        h(
          "div",
          { className: "row between" },
          h("span", { className: "muted" }, `已选择 ${labState.inkwellSelectedPaths.size} / ${selectedProject.documents.length} 份文档`),
          h(
            "div",
            { className: "row" },
            h(
              "button",
              {
                type: "button",
                className: "text-btn small",
                onClick: () => {
                  for (const d of selectedProject.documents) labState.inkwellSelectedPaths.add(d);
                  renderApp();
                },
              },
              "全选"
            ),
            h(
              "button",
              {
                type: "button",
                className: "text-btn small",
                onClick: () => {
                  labState.inkwellSelectedPaths.clear();
                  renderApp();
                },
              },
              "清空"
            ),
            h(
              "button",
              {
                type: "button",
                className: "primary small",
                disabled: labState.importing || labState.inkwellSelectedPaths.size === 0,
                onClick: () => void handleImportFromInkwell(),
              },
              labState.importing ? "正在导入…" : "从 Inkwell 导入"
            )
          )
        )
      );
      const docList = h("div", { className: "chip-group" });
      for (const docPath of selectedProject.documents) {
        const checked = labState.inkwellSelectedPaths.has(docPath);
        docList.appendChild(
          h(
            "label",
            { className: "check-label" },
            h("input", {
              type: "checkbox",
              checked,
              onChange: (ev) => {
                if ((ev.target as HTMLInputElement).checked) {
                  labState.inkwellSelectedPaths.add(docPath);
                } else {
                  labState.inkwellSelectedPaths.delete(docPath);
                }
                renderApp();
              },
            }),
            h("span", { className: "mono" }, docPath)
          )
        );
      }
      docWrap.appendChild(docList);
      inkwellCard.appendChild(docWrap);
    }
  }
  container.appendChild(inkwellCard);

  // Section 3: Import batches
  const batchCard = h("section", { className: "card" });
  batchCard.appendChild(
    h(
      "div",
      { className: "card-head" },
      h("h2", null, "导入批次记录"),
      h(
        "button",
        {
          type: "button",
          className: "quiet small",
          onClick: () => void refreshImportBatches().then(renderApp),
        },
        "刷新记录"
      )
    )
  );
  if (labState.importBatches.length === 0) {
    batchCard.appendChild(h("div", { className: "muted" }, "暂无历史导入批次。"));
  } else {
    const table = h("table");
    table.appendChild(
      h(
        "thead",
        null,
        h(
          "tr",
          null,
          h("th", null, "时间"),
          h("th", null, "方式"),
          h("th", null, "作品"),
          h("th", null, "状态"),
          h("th", null, "进度"),
          h("th", null, "新增 / 跳过 / 重复"),
          h("th", null, "操作")
        )
      )
    );
    const tbody = h("tbody");
    for (const b of labState.importBatches) {
      const pct = b.totalItems > 0 ? Math.min(100, Math.round((b.processedItems / b.totalItems) * 100)) : 0;
      const barFill = h("div");
      barFill.style.width = `${pct}%`;
      const canCancel = b.status === "pending" || b.status === "running";
      const canResume = b.status === "cancelled" || b.status === "pending" || b.status === "failed";
      tbody.appendChild(
        h(
          "tr",
          null,
          h("td", null, formatTime(b.createdAt)),
          h("td", null, b.batchType === "inkwell" ? "Inkwell 历史" : "本地文件"),
          h("td", null, b.workName || b.workId),
          h(
            "td",
            null,
            badge(batchStatusLabel(b.status), batchStatusTone(b.status)),
            b.errorMessage ? h("div", { className: "muted" }, b.errorMessage) : null
          ),
          h(
            "td",
            null,
            h("div", { className: "progress-bar" }, barFill),
            h("span", { className: "muted" }, `${b.processedItems}/${b.totalItems} (${pct}%)`)
          ),
          h("td", null, `候选对 ${b.pairsCreated} / 跳过 ${b.skippedItems} / 重复 ${b.duplicatesFound}`),
          h(
            "td",
            null,
            h(
              "div",
              { className: "row" },
              canCancel
                ? h(
                    "button",
                    {
                      type: "button",
                      className: "quiet small",
                      onClick: () => void handleCancelBatch(b.id),
                    },
                    "取消导入"
                  )
                : null,
              canResume
                ? h(
                    "button",
                    {
                      type: "button",
                      className: "primary small",
                      onClick: () => void handleResumeBatch(b.id),
                    },
                    "继续导入"
                  )
                : null
            )
          )
        )
      );
    }
    table.appendChild(tbody);
    batchCard.appendChild(h("div", { className: "table-wrap" }, table));
  }
  container.appendChild(batchCard);

  return container;
}

// ---------- Page 4: Preference Pairs ----------

async function runRefreshPairs(): Promise<void> {
  try {
    await refreshPairs();
    renderApp();
  } catch (err) {
    showToast(errorMessageOf(err), true);
  }
}

async function handleReviewPair(
  sampleId: string,
  reviewStatus: "confirmed" | "excluded" | "deferred" | "needs_review" | "pending"
): Promise<void> {
  const draft = labState.pairDraft;
  try {
    const res = await rpc<{ pair: PreferencePairView }>(RPC_METHODS.PAIRS_REVIEW, {
      sampleId,
      reviewStatus,
      preferenceLabel: draft?.preferenceLabel,
      changeType: draft?.changeType,
      trainingAllowed: draft?.trainingAllowed,
      reviewNote: draft?.reviewNote,
      excludeReason:
        reviewStatus === "excluded"
          ? draft?.excludeReason || draft?.reviewNote || undefined
          : undefined,
    });
    const idx = labState.pairs.findIndex((p) => p.sampleId === sampleId);
    if (idx >= 0) {
      labState.pairs[idx] = res.pair;
    }
    syncPairDraft(res.pair);
    await refreshOverviewAndSettings();
    renderApp();
    showToast(`已更新为「${reviewStatusLabel(reviewStatus)}」。`);
  } catch (err) {
    showToast(errorMessageOf(err), true);
  }
}

async function handleRestorePairs(sampleIds: string[]): Promise<void> {
  if (sampleIds.length === 0) return;
  try {
    const res = await rpc<{ updated: number }>(RPC_METHODS.PAIRS_RESTORE, { sampleIds });
    labState.checkedPairIds.clear();
    await Promise.all([refreshPairs(), refreshOverviewAndSettings()]);
    renderApp();
    showToast(`已恢复 ${res.updated} 条样本。`);
  } catch (err) {
    showToast(errorMessageOf(err), true);
  }
}

async function handleBatchExclude(): Promise<void> {
  const ids = Array.from(labState.checkedPairIds);
  if (ids.length === 0) return;
  try {
    const res = await rpc<{ updated: number }>(RPC_METHODS.PAIRS_BATCH_EXCLUDE, {
      sampleIds: ids,
      reason: labState.batchExcludeReason.trim() || "批量排除",
    });
    labState.checkedPairIds.clear();
    labState.batchExcludeReason = "";
    await Promise.all([refreshPairs(), refreshOverviewAndSettings()]);
    renderApp();
    showToast(`已批量排除 ${res.updated} 条样本。`);
  } catch (err) {
    showToast(errorMessageOf(err), true);
  }
}

function renderPairsPage(): HTMLElement {
  const container = h("div", { className: "lab-container" });
  const works = collectKnownWorks();

  const filterBar = h("div", { className: "filter-bar" });
  filterBar.appendChild(
    h(
      "label",
      { className: "filter-field" },
      "作品",
      buildSelectOptions(
        [{ value: "", label: "全部" }, ...works.map((w) => ({ value: w.workId, label: w.workName }))],
        labState.pairFilter.workId ?? "",
        (val) => {
          labState.pairFilter.workId = val || undefined;
        },
        "作品筛选"
      )
    )
  );
  filterBar.appendChild(
    h(
      "label",
      { className: "filter-field" },
      "章节",
      h("input", {
        type: "text",
        placeholder: "章节 ID",
        value: labState.pairFilter.chapterId ?? "",
        onInput: (ev) => {
          labState.pairFilter.chapterId = (ev.target as HTMLInputElement).value.trim() || undefined;
        },
      })
    )
  );
  filterBar.appendChild(
    h(
      "label",
      { className: "filter-field" },
      "开始日期",
      h("input", {
        type: "date",
        value: labState.pairFilter.from ?? "",
        onChange: (ev) => {
          labState.pairFilter.from = (ev.target as HTMLInputElement).value || undefined;
        },
      })
    )
  );
  filterBar.appendChild(
    h(
      "label",
      { className: "filter-field" },
      "结束日期",
      h("input", {
        type: "date",
        value: labState.pairFilter.to ?? "",
        onChange: (ev) => {
          labState.pairFilter.to = (ev.target as HTMLInputElement).value || undefined;
        },
      })
    )
  );
  filterBar.appendChild(
    h(
      "label",
      { className: "filter-field" },
      "修改类型",
      buildSelectOptions(
        [
          { value: "", label: "全部" },
          ...CHANGE_TYPES.map((ct) => ({ value: ct, label: CHANGE_TYPE_LABELS[ct] })),
        ],
        labState.pairFilter.changeType ?? "",
        (val) => {
          labState.pairFilter.changeType = (val || "") as ChangeType | "";
        },
        "修改类型筛选"
      )
    )
  );
  filterBar.appendChild(
    h(
      "label",
      { className: "filter-field" },
      "来源",
      buildSelectOptions(
        [{ value: "", label: "全部" }, ...SOURCE_TYPE_OPTIONS],
        labState.pairFilter.sourceType ?? "",
        (val) => {
          labState.pairFilter.sourceType = (val || "") as VersionSourceType | "";
        },
        "来源筛选"
      )
    )
  );
  filterBar.appendChild(
    h(
      "label",
      { className: "filter-field" },
      "反馈状态",
      buildSelectOptions(
        [
          { value: "all", label: "全部" },
          { value: "with_feedback", label: "有反馈标签" },
          { value: "without_feedback", label: "无反馈标签" },
          { value: "explicit", label: "明确反馈" },
          { value: "implicit", label: "隐式信号" },
        ],
        labState.pairFilter.feedbackFilter ?? "all",
        (val) => {
          labState.pairFilter.feedbackFilter = val as PairFilter["feedbackFilter"];
        },
        "反馈筛选"
      )
    )
  );
  filterBar.appendChild(
    h(
      "label",
      { className: "filter-field" },
      "审阅状态",
      buildSelectOptions(
        [
          { value: "all", label: "全部" },
          ...Object.entries(REVIEW_STATUS_LABELS).map(([k, v]) => ({ value: k, label: v })),
        ],
        labState.pairFilter.reviewStatus ?? "all",
        (val) => {
          labState.pairFilter.reviewStatus = val as ReviewStatus | "all";
        },
        "审阅状态筛选"
      )
    )
  );
  filterBar.appendChild(
    h(
      "label",
      { className: "filter-field" },
      "可信度",
      buildSelectOptions(
        [
          { value: "all", label: "全部" },
          { value: "high", label: "高可信" },
          { value: "medium", label: "中可信" },
          { value: "low", label: "低可信" },
        ],
        labState.pairFilter.confidence ?? "all",
        (val) => {
          labState.pairFilter.confidence = val as ConfidenceLevel | "all";
        },
        "可信度筛选"
      )
    )
  );
  filterBar.appendChild(
    h(
      "label",
      { className: "filter-field" },
      "训练授权",
      buildSelectOptions(
        [
          { value: "all", label: "全部" },
          { value: "true", label: "已授权训练" },
          { value: "false", label: "未授权训练" },
        ],
        labState.pairFilter.trainingAllowed === true
          ? "true"
          : labState.pairFilter.trainingAllowed === false
            ? "false"
            : "all",
        (val) => {
          labState.pairFilter.trainingAllowed = val === "true" ? true : val === "false" ? false : "all";
        },
        "训练授权筛选"
      )
    )
  );
  filterBar.appendChild(
    h(
      "label",
      { className: "filter-field" },
      "重复标记",
      buildSelectOptions(
        [
          { value: "all", label: "全部" },
          { value: "exclude_duplicate", label: "排除重复" },
          { value: "only_duplicate", label: "仅看重复" },
        ],
        labState.pairFilter.duplicateFilter ?? "all",
        (val) => {
          labState.pairFilter.duplicateFilter = val as PairFilter["duplicateFilter"];
        },
        "重复筛选"
      )
    )
  );
  filterBar.appendChild(
    h(
      "label",
      { className: "filter-field" },
      "篇幅变化",
      buildSelectOptions(
        [
          { value: "all", label: "全部" },
          { value: "longer", label: "变长" },
          { value: "shorter", label: "变短" },
          { value: "equal", label: "等长" },
        ],
        labState.pairFilter.lengthRelation ?? "all",
        (val) => {
          labState.pairFilter.lengthRelation = val as LengthRelation | "all";
        },
        "篇幅变化筛选"
      )
    )
  );
  filterBar.appendChild(
    h(
      "label",
      { className: "filter-field grow" },
      "搜索正文",
      h("input", {
        type: "search",
        placeholder: "搜索原文、修改稿或备注…",
        value: labState.pairFilter.query ?? "",
        onInput: (ev) => {
          labState.pairFilter.query = (ev.target as HTMLInputElement).value;
        },
        onKeyDown: (ev) => {
          if (ev.key === "Enter") {
            labState.pairFilter.offset = 0;
            void runRefreshPairs();
          }
        },
      })
    )
  );
  filterBar.appendChild(
    h(
      "div",
      { className: "filter-actions" },
      h(
        "button",
        {
          type: "button",
          className: "primary small",
          onClick: () => {
            labState.pairFilter.offset = 0;
            void runRefreshPairs();
          },
        },
        "应用筛选"
      ),
      h(
        "button",
        {
          type: "button",
          className: "quiet small",
          onClick: () => {
            labState.pairFilter = { limit: 50, offset: 0, duplicateFilter: "all", reviewStatus: "all" };
            void runRefreshPairs();
          },
        },
        "重置"
      )
    )
  );
  container.appendChild(filterBar);

  if (labState.pairs.length === 0) {
    container.appendChild(h("div", { className: "empty-state" }, "暂无匹配的偏好数据样本。"));
    return container;
  }

  const allChecked =
    labState.pairs.length > 0 && labState.pairs.every((p) => labState.checkedPairIds.has(p.sampleId));
  const selectedIds = Array.from(labState.checkedPairIds);

  const queueHead = h(
    "div",
    { className: "pair-queue-head" },
    h(
      "label",
      { className: "check-label" },
      h("input", {
        type: "checkbox",
        checked: allChecked,
        ariaLabel: "全选当前队列",
        onChange: (ev) => {
          if ((ev.target as HTMLInputElement).checked) {
            for (const p of labState.pairs) labState.checkedPairIds.add(p.sampleId);
          } else {
            labState.checkedPairIds.clear();
          }
          renderApp();
        },
      }),
      `共 ${labState.pairsTotal} 条${selectedIds.length > 0 ? `（已选 ${selectedIds.length}）` : ""}`
    ),
    h(
      "div",
      { className: "row" },
      h(
        "button",
        {
          type: "button",
          className: "danger small",
          disabled: selectedIds.length === 0,
          onClick: () => void handleBatchExclude(),
        },
        "批量排除"
      ),
      h(
        "button",
        {
          type: "button",
          className: "quiet small",
          disabled: selectedIds.length === 0,
          onClick: () => void handleRestorePairs(selectedIds),
        },
        "恢复已排除"
      )
    )
  );

  const queueList = h("div", { className: "pair-queue-list" });
  for (const pair of labState.pairs) {
    const isSelected = pair.sampleId === labState.selectedPairId;
    const isChecked = labState.checkedPairIds.has(pair.sampleId);
    queueList.appendChild(
      h(
        "div",
        { className: isSelected ? "pair-item selected" : "pair-item" },
        h("input", {
          type: "checkbox",
          checked: isChecked,
          ariaLabel: `选择样本 ${pair.sampleId.slice(0, 8)}`,
          onChange: (ev) => {
            if ((ev.target as HTMLInputElement).checked) {
              labState.checkedPairIds.add(pair.sampleId);
            } else {
              labState.checkedPairIds.delete(pair.sampleId);
            }
            renderApp();
          },
        }),
        h(
          "button",
          {
            type: "button",
            className: "pair-item-btn",
            onClick: () => {
              labState.selectedPairId = pair.sampleId;
              syncPairDraft(pair);
              renderApp();
            },
          },
          h("span", { className: "pair-item-snippet" }, truncateText(pair.originalText || pair.revisedText || "（空样本）", 54)),
          h(
            "div",
            { className: "pair-item-tags" },
            badge(reviewStatusLabel(pair.reviewStatus), reviewStatusTone(pair.reviewStatus)),
            badge(preferenceLabelText(pair.preferenceLabel), "neutral"),
            !pair.authorConfirmed ? badge("未确认", "warn") : null,
            pair.labelStrength === "implicit" ? badge("隐式信号", "warn") : null,
            pair.isDuplicate ? badge("重复", "muted") : null
          )
        )
      )
    );
  }

  const queue = h("aside", { className: "pair-queue" }, queueHead, queueList);

  const activePair = labState.pairs.find((p) => p.sampleId === labState.selectedPairId) ?? labState.pairs[0];
  if (!labState.pairDraft || labState.pairDraft.sampleId !== activePair.sampleId) {
    syncPairDraft(activePair);
  }
  const draft = labState.pairDraft!;

  const detail = h("section", { className: "pair-detail" });
  detail.appendChild(
    h(
      "div",
      { className: "traj-head" },
      h(
        "div",
        { className: "traj-meta" },
        h("strong", null, `${activePair.workName} · ${activePair.chapterTitle}`),
        badge(reviewStatusLabel(activePair.reviewStatus), reviewStatusTone(activePair.reviewStatus)),
        badge(confidenceLabel(activePair.alignmentConfidence), confidenceTone(activePair.alignmentConfidence)),
        badge(sourceTypeLabel(activePair.sourceType), "neutral"),
        badge(lengthRelationLabel(activePair.lengthRelation), "muted"),
        activePair.isDuplicate ? badge(`重复样本（指向 ${activePair.duplicateOfSampleId?.slice(0, 8) ?? "原样本"}）`, "warn") : null
      ),
      h("span", { className: "mono muted" }, `sample: ${activePair.sampleId.slice(0, 12)}`)
    )
  );

  if (!activePair.authorConfirmed || activePair.labelStrength === "implicit" || activePair.excluded) {
    const notices: string[] = [];
    if (!activePair.authorConfirmed) notices.push("此样本尚未由作者明确确认，默认不会作为正样本导出");
    if (activePair.labelStrength === "implicit") notices.push("当前偏好标签为隐式推断（弱标签），请审阅后确认");
    if (activePair.excluded) notices.push(`已排除${activePair.excludeReason ? `：${activePair.excludeReason}` : ""}`);
    detail.appendChild(h("div", { className: "banner warn" }, notices.join("；") + "。"));
  }

  if (activePair.contextBefore || activePair.contextAfter) {
    detail.appendChild(
      h(
        "div",
        { className: "prose-box" },
        h("span", { className: "prose-label" }, "上下文"),
        activePair.contextBefore
          ? h("div", { className: "prose-context" }, `前文：${activePair.contextBefore}`)
          : null,
        activePair.contextAfter
          ? h("div", { className: "prose-context" }, `后文：${activePair.contextAfter}`)
          : null
      )
    );
  }

  const compare = h("div", { className: "prose-compare" });
  compare.appendChild(
    h(
      "div",
      { className: "prose-box deleted" },
      h("span", { className: "prose-label" }, "原文"),
      h("div", { className: "prose-text" }, activePair.originalText || "（空）")
    )
  );
  compare.appendChild(
    h(
      "div",
      { className: "prose-box" },
      h(
        "span",
        { className: "prose-label" },
        activePair.originKind === "live"
          ? activePair.provider
            ? `AI 建议（${activePair.provider}${activePair.model ? ` · ${activePair.model}` : ""}）`
            : "AI 建议"
          : "历史修改版本"
      ),
      h("div", { className: "prose-text" }, activePair.revisedText || "（空）")
    )
  );
  if (activePair.finalText && activePair.finalText !== activePair.revisedText) {
    compare.appendChild(
      h(
        "div",
        { className: "prose-box added" },
        h("span", { className: "prose-label" }, "作者最终版本"),
        h("div", { className: "prose-text" }, activePair.finalText)
      )
    );
  }
  detail.appendChild(compare);

  if (activePair.feedbackTags.length > 0 || activePair.feedbackNote) {
    const strip = h("div", { className: "feedback-strip" }, h("strong", null, "作者建议反馈："));
    for (const tag of activePair.feedbackTags) strip.appendChild(badge(tag, "warn"));
    if (activePair.feedbackNote) strip.appendChild(h("span", null, activePair.feedbackNote));
    detail.appendChild(strip);
  }

  // Change type chips (13 types)
  const chipGroup = h("div", { className: "chip-group" });
  for (const ct of CHANGE_TYPES) {
    chipGroup.appendChild(
      h(
        "button",
        {
          type: "button",
          className: draft.changeType === ct ? "chip selected" : "chip",
          ariaLabel: `修改类型：${CHANGE_TYPE_LABELS[ct]}`,
          onClick: () => {
            if (isValidChangeType(ct)) {
              draft.changeType = ct;
              renderApp();
            }
          },
        },
        CHANGE_TYPE_LABELS[ct]
      )
    );
  }
  detail.appendChild(h("div", { className: "stack" }, h("strong", { className: "stat-label" }, "修改类型标签（可编辑）"), chipGroup));

  // 5-way preference judgment (never forced binary!)
  const judgeGrid = h("div", { className: "judgment-grid" });
  for (const opt of PREFERENCE_OPTIONS) {
    judgeGrid.appendChild(
      h(
        "button",
        {
          type: "button",
          className: draft.preferenceLabel === opt.value ? "judgment-btn selected" : "judgment-btn",
          onClick: () => {
            if (isValidPreferenceLabel(opt.value)) {
              draft.preferenceLabel = opt.value;
              renderApp();
            }
          },
        },
        opt.label
      )
    );
  }
  detail.appendChild(
    h(
      "div",
      { className: "stack" },
      h("strong", { className: "stat-label" }, "偏好判断（支持五向选择，不强迫二选一）"),
      judgeGrid
    )
  );

  // Note & Training allowed
  detail.appendChild(
    h(
      "div",
      { className: "stack" },
      h("label", { className: "stat-label" }, "审阅备注（可选）"),
      h("textarea", {
        rows: 2,
        placeholder: "记录为何偏好某一版本或为何暂缓/排除…",
        value: draft.reviewNote,
        onInput: (ev) => {
          draft.reviewNote = (ev.target as HTMLTextAreaElement).value;
        },
      }),
      h(
        "label",
        { className: "check-label" },
        h("input", {
          type: "checkbox",
          checked: draft.trainingAllowed,
          onChange: (ev) => {
            draft.trainingAllowed = (ev.target as HTMLInputElement).checked;
          },
        }),
        "允许用于训练"
      )
    )
  );

  // Action bar
  detail.appendChild(
    h(
      "div",
      { className: "row between" },
      h(
        "div",
        { className: "row" },
        h(
          "button",
          {
            type: "button",
            className: "primary",
            onClick: () => void handleReviewPair(activePair.sampleId, "confirmed"),
          },
          "确认"
        ),
        h(
          "button",
          {
            type: "button",
            className: "quiet",
            onClick: () => void handleReviewPair(activePair.sampleId, "deferred"),
          },
          "稍后处理"
        ),
        h(
          "button",
          {
            type: "button",
            className: "quiet",
            onClick: () => void handleReviewPair(activePair.sampleId, "needs_review"),
          },
          "标记待核对"
        )
      ),
      h(
        "div",
        { className: "row" },
        activePair.excluded
          ? h(
              "button",
              {
                type: "button",
                className: "quiet",
                onClick: () => void handleRestorePairs([activePair.sampleId]),
              },
              "恢复"
            )
          : h(
              "button",
              {
                type: "button",
                className: "danger",
                onClick: () => void handleReviewPair(activePair.sampleId, "excluded"),
              },
              "排除"
            )
      )
    )
  );

  container.appendChild(h("div", { className: "pairs-layout" }, queue, detail));
  return container;
}

// ---------- Page 5: Settings & Export ----------

async function handleSaveGlobalSetting(
  patch: Partial<Pick<PluginSettings, "captureEnabled" | "paused" | "crossWorkSharing" | "defaultSourceType">>
): Promise<void> {
  try {
    const next = await rpc<PluginSettings>(RPC_METHODS.SETTINGS_SAVE, patch);
    labState.settings = next;
    await refreshOverviewAndSettings();
    renderApp();
    showToast("设置已保存。");
  } catch (err) {
    showToast(errorMessageOf(err), true);
  }
}

async function handleSaveWorkAuth(input: {
  workId: string;
  workName: string;
  allowHistoryImport?: boolean;
  allowLiveCapture?: boolean;
  allowTraining?: boolean;
}): Promise<void> {
  try {
    const next = await rpc<PluginSettings>(RPC_METHODS.SETTINGS_WORK_AUTH, input);
    labState.settings = next;
    await refreshOverviewAndSettings();
    renderApp();
  } catch (err) {
    showToast(errorMessageOf(err), true);
  }
}

async function handlePreviewExport(): Promise<void> {
  labState.exporting = true;
  renderApp();
  try {
    const preview = await rpc<ExportPreviewResult>(RPC_METHODS.EXPORT_PREVIEW, labState.exportOptions);
    labState.exportPreview = preview;
    showToast(`预览就绪：共 ${preview.sampleCount} 条样本。`);
  } catch (err) {
    showToast(errorMessageOf(err), true);
  } finally {
    labState.exporting = false;
    renderApp();
  }
}

async function handleRunExport(): Promise<void> {
  labState.exporting = true;
  renderApp();
  try {
    const res = await rpc<ExportRunResult>(RPC_METHODS.EXPORT_RUN, labState.exportOptions);
    downloadFile(res.filename, res.content, res.mimeType);
    await refreshExportHistory();
    showToast(`已生成并触发下载：${res.filename}（${res.sampleCount} 条）。`);
  } catch (err) {
    showToast(errorMessageOf(err), true);
  } finally {
    labState.exporting = false;
    renderApp();
  }
}

async function handleDeleteWork(workId: string): Promise<void> {
  try {
    await rpc<{ deleted: boolean; workId: string }>(RPC_METHODS.DATA_DELETE_WORK, { workId, confirm: true });
    labState.confirmDeleteWorkId = null;
    labState.exportPreview = null;
    await Promise.all([refreshOverviewAndSettings(), refreshExportHistory()]);
    renderApp();
    showToast(`已删除作品「${workId}」的插件数据。`);
  } catch (err) {
    showToast(errorMessageOf(err), true);
  }
}

async function handleWipeAll(): Promise<void> {
  try {
    await rpc<{ wiped: boolean }>(RPC_METHODS.DATA_WIPE_ALL, { confirm: true });
    labState.confirmWipeAll = false;
    labState.exportPreview = null;
    labState.pairs = [];
    labState.trajectories = [];
    labState.importBatches = [];
    labState.exportHistory = [];
    await refreshOverviewAndSettings();
    renderApp();
    showToast("已清空 Author Lab 全部本地数据。");
  } catch (err) {
    showToast(errorMessageOf(err), true);
  }
}

function renderSettingsPage(): HTMLElement {
  const container = h("div", { className: "lab-container" });
  const settings = labState.settings;
  const works = collectKnownWorks();

  // Privacy status
  container.appendChild(
    h(
      "section",
      { className: "card" },
      h("div", { className: "card-head" }, h("h2", null, "隐私与本地优先状态")),
      h(
        "div",
        { className: "row" },
        badge("默认不联网（已禁用网络）", "good"),
        badge(settings?.crossWorkSharing ? "已允许跨作品共享" : "默认禁止跨作品共享", settings?.crossWorkSharing ? "warn" : "good"),
        badge("数据保存在独立 SQLite 数据库", "accent")
      ),
      h(
        "p",
        { className: "card-desc" },
        labState.overview?.storageDir
          ? `存储位置：${labState.overview.storageDir}/author-lab.sqlite（插件数据与 Inkwell 正文库完全隔离）`
          : "插件数据保存在独立的 author-lab.sqlite 数据库中，不会修改 Inkwell 正文库。"
      )
    )
  );

  // Master capture switches
  if (settings) {
    container.appendChild(
      h(
        "section",
        { className: "card" },
        h("div", { className: "card-head" }, h("h2", null, "采集控制")),
        h(
          "div",
          { className: "setting-row" },
          h(
            "div",
            { className: "setting-info" },
            h("strong", null, "总采集开关"),
            h("span", null, "默认关闭。只有同时开启总开关且对应作品授权“未来编辑采集”时，才会记录编辑轨迹。")
          ),
          h(
            "label",
            { className: "check-label" },
            h("input", {
              type: "checkbox",
              checked: settings.captureEnabled,
              onChange: (ev) => {
                void handleSaveGlobalSetting({ captureEnabled: (ev.target as HTMLInputElement).checked });
              },
            }),
            settings.captureEnabled ? "已开启" : "已关闭"
          )
        ),
        h(
          "div",
          { className: "setting-row" },
          h(
            "div",
            { className: "setting-info" },
            h("strong", null, "暂停开关"),
            h("span", null, "临时暂停所有实时事件记录，保留现有数据和作品授权。")
          ),
          h(
            "label",
            { className: "check-label" },
            h("input", {
              type: "checkbox",
              checked: settings.paused,
              onChange: (ev) => {
                void handleSaveGlobalSetting({ paused: (ev.target as HTMLInputElement).checked });
              },
            }),
            settings.paused ? "已暂停" : "未暂停"
          )
        ),
        h(
          "div",
          { className: "setting-row" },
          h(
            "div",
            { className: "setting-info" },
            h("strong", null, "默认导入来源类型"),
            h("span", null, "用于未明确标记来源的历史版本。")
          ),
          buildSelectOptions(
            SOURCE_TYPE_OPTIONS,
            settings.defaultSourceType,
            (val) => {
              if (isValidSourceType(val)) void handleSaveGlobalSetting({ defaultSourceType: val });
            },
            "默认导入来源类型"
          )
        )
      )
    );
  }

  // Per-work granular permissions
  const workAuthCard = h("section", { className: "card" });
  workAuthCard.appendChild(h("div", { className: "card-head" }, h("h2", null, "按作品细粒度授权")));
  workAuthCard.appendChild(
    h(
      "p",
      { className: "card-desc" },
      "每部作品的权限默认全部关闭且彼此隔离，可分别控制历史版本导入、未来编辑采集与训练用途授权。"
    )
  );
  if (works.length === 0) {
    workAuthCard.appendChild(h("div", { className: "muted" }, "暂无已知作品。可在 Inkwell 插件管理授权作品或先导入历史版本。"));
  } else {
    const table = h("table");
    table.appendChild(
      h(
        "thead",
        null,
        h(
          "tr",
          null,
          h("th", null, "作品"),
          h("th", null, "历史版本导入"),
          h("th", null, "未来编辑采集"),
          h("th", null, "训练用途授权")
        )
      )
    );
    const tbody = h("tbody");
    for (const w of works) {
      const auth = settings?.works[w.workId];
      tbody.appendChild(
        h(
          "tr",
          null,
          h("td", null, h("strong", null, w.workName), h("div", { className: "mono muted" }, w.workId)),
          h(
            "td",
            null,
            h("input", {
              type: "checkbox",
              checked: Boolean(auth?.allowHistoryImport),
              ariaLabel: `${w.workName} 历史版本导入`,
              onChange: (ev) => {
                void handleSaveWorkAuth({
                  workId: w.workId,
                  workName: w.workName,
                  allowHistoryImport: (ev.target as HTMLInputElement).checked,
                });
              },
            })
          ),
          h(
            "td",
            null,
            h("input", {
              type: "checkbox",
              checked: Boolean(auth?.allowLiveCapture),
              ariaLabel: `${w.workName} 未来编辑采集`,
              onChange: (ev) => {
                void handleSaveWorkAuth({
                  workId: w.workId,
                  workName: w.workName,
                  allowLiveCapture: (ev.target as HTMLInputElement).checked,
                });
              },
            })
          ),
          h(
            "td",
            null,
            h("input", {
              type: "checkbox",
              checked: Boolean(auth?.allowTraining),
              ariaLabel: `${w.workName} 训练用途授权`,
              onChange: (ev) => {
                void handleSaveWorkAuth({
                  workId: w.workId,
                  workName: w.workName,
                  allowTraining: (ev.target as HTMLInputElement).checked,
                });
              },
            })
          )
        )
      );
    }
    table.appendChild(tbody);
    workAuthCard.appendChild(h("div", { className: "table-wrap" }, table));
  }
  container.appendChild(workAuthCard);

  // Export builder
  const exportCard = h("section", { className: "card" });
  exportCard.appendChild(h("div", { className: "card-head" }, h("h2", null, "导出构建器")));
  exportCard.appendChild(
    h(
      "p",
      { className: "card-desc" },
      "默认导出仅包含“已由作者明确确认 + 允许训练 + 未排除 + 非重复”的高质量样本。所有 sample_id 与 group_id 均由 SHA-256 确定性生成。"
    )
  );

  const exportFilters = h(
    "div",
    { className: "filter-bar" },
    h(
      "label",
      { className: "filter-field" },
      "导出类型",
      buildSelectOptions(
        [
          { value: "preference_pairs", label: "成对偏好数据集" },
          { value: "full_trajectories", label: "完整修改轨迹" },
          { value: "metadata_only", label: "仅统计与元数据（不含正文）" },
        ],
        labState.exportOptions.exportType,
        (val) => {
          labState.exportOptions.exportType = val as ExportType;
          labState.exportPreview = null;
        },
        "导出类型"
      )
    ),
    h(
      "label",
      { className: "filter-field" },
      "导出格式",
      buildSelectOptions(
        [
          { value: "jsonl", label: "JSONL" },
          { value: "json", label: "JSON" },
          { value: "csv", label: "CSV" },
        ],
        labState.exportOptions.format,
        (val) => {
          labState.exportOptions.format = val as ExportFormat;
          labState.exportPreview = null;
        },
        "导出格式"
      )
    ),
    h(
      "label",
      { className: "filter-field" },
      "作品范围",
      buildSelectOptions(
        [{ value: "", label: "全部已授权作品" }, ...works.map((w) => ({ value: w.workId, label: w.workName }))],
        labState.exportOptions.workId ?? "",
        (val) => {
          labState.exportOptions.workId = val || undefined;
          labState.exportPreview = null;
        },
        "导出作品范围"
      )
    ),
    h(
      "label",
      { className: "filter-field" },
      "起始日期",
      h("input", {
        type: "date",
        value: labState.exportOptions.from ?? "",
        onChange: (ev) => {
          labState.exportOptions.from = (ev.target as HTMLInputElement).value || undefined;
          labState.exportPreview = null;
        },
      })
    ),
    h(
      "label",
      { className: "filter-field" },
      "结束日期",
      h("input", {
        type: "date",
        value: labState.exportOptions.to ?? "",
        onChange: (ev) => {
          labState.exportOptions.to = (ev.target as HTMLInputElement).value || undefined;
          labState.exportPreview = null;
        },
      })
    )
  );
  exportCard.appendChild(exportFilters);

  exportCard.appendChild(
    h(
      "div",
      { className: "row" },
      h(
        "label",
        { className: "check-label" },
        h("input", {
          type: "checkbox",
          checked: Boolean(labState.exportOptions.includeUnconfirmed),
          onChange: (ev) => {
            labState.exportOptions.includeUnconfirmed = (ev.target as HTMLInputElement).checked;
            labState.exportPreview = null;
          },
        }),
        "包含未确认样本（默认不选）"
      ),
      h(
        "label",
        { className: "check-label" },
        h("input", {
          type: "checkbox",
          checked: Boolean(labState.exportOptions.includeWeakLabels),
          onChange: (ev) => {
            labState.exportOptions.includeWeakLabels = (ev.target as HTMLInputElement).checked;
            labState.exportPreview = null;
          },
        }),
        "包含弱标签（默认不选）"
      ),
      h(
        "label",
        { className: "check-label" },
        h("input", {
          type: "checkbox",
          checked: Boolean(labState.exportOptions.includeExcluded),
          onChange: (ev) => {
            labState.exportOptions.includeExcluded = (ev.target as HTMLInputElement).checked;
            labState.exportPreview = null;
          },
        }),
        "包含已排除样本（默认不选）"
      ),
      h(
        "label",
        { className: "check-label" },
        h("input", {
          type: "checkbox",
          checked: Boolean(labState.exportOptions.includeDuplicates),
          onChange: (ev) => {
            labState.exportOptions.includeDuplicates = (ev.target as HTMLInputElement).checked;
            labState.exportPreview = null;
          },
        }),
        "包含重复样本（默认不选）"
      )
    )
  );

  exportCard.appendChild(
    h(
      "div",
      { className: "row" },
      h(
        "button",
        {
          type: "button",
          className: "quiet",
          disabled: labState.exporting,
          onClick: () => void handlePreviewExport(),
        },
        "1. 预览导出"
      ),
      h(
        "button",
        {
          type: "button",
          className: "primary",
          disabled: labState.exporting || !labState.exportPreview,
          onClick: () => void handleRunExport(),
        },
        labState.exporting ? "处理中…" : "2. 确认导出并下载"
      )
    )
  );

  if (labState.exportPreview) {
    const pv = labState.exportPreview;
    const warningList = pv.warnings.length > 0 ? h("ul", { className: "banner-list" }) : null;
    if (warningList) {
      for (const w of pv.warnings) warningList.appendChild(h("li", null, w));
    }
    exportCard.appendChild(
      h(
        "div",
        { className: "banner good" },
        h(
          "div",
          { className: "stack" },
          h(
            "strong",
            null,
            `导出预览：${exportTypeLabel(pv.exportType)}（${pv.format.toUpperCase()}）· 将导出 ${pv.sampleCount} 条（默认过滤 ${pv.excludedByDefault} 条）`
          ),
          h("span", null, `正文范围：${pv.textScope}`),
          h("span", null, `隐私说明：${pv.privacyNotice}`),
          h("span", { className: "mono" }, `字段：${pv.fields.join(", ")}`),
          h("span", { className: "mono muted" }, `determinismKey: ${pv.determinismKey}`),
          warningList
        )
      )
    );
  }

  // Export history
  if (labState.exportHistory.length > 0) {
    const table = h("table");
    table.appendChild(
      h(
        "thead",
        null,
        h(
          "tr",
          null,
          h("th", null, "导出时间"),
          h("th", null, "文件名"),
          h("th", null, "类型 / 格式"),
          h("th", null, "样本数"),
          h("th", null, "SHA-256")
        )
      )
    );
    const tbody = h("tbody");
    for (const item of labState.exportHistory) {
      tbody.appendChild(
        h(
          "tr",
          null,
          h("td", null, formatTime(item.exportedAt)),
          h("td", { className: "mono" }, item.filename),
          h("td", null, `${exportTypeLabel(item.exportType)} · ${item.format.toUpperCase()}`),
          h("td", null, String(item.sampleCount)),
          h("td", { className: "mono muted" }, item.sha256.slice(0, 16) + "…")
        )
      );
    }
    table.appendChild(tbody);
    exportCard.appendChild(h("h3", { className: "stat-label" }, "导出历史"));
    exportCard.appendChild(h("div", { className: "table-wrap" }, table));
  }
  container.appendChild(exportCard);

  // Danger zone (inline confirmations — never window.confirm)
  const dangerCard = h("section", { className: "card danger-zone" });
  dangerCard.appendChild(h("div", { className: "card-head" }, h("h2", null, "危险操作：数据删除")));
  dangerCard.appendChild(
    h(
      "p",
      { className: "card-desc" },
      "以下操作仅删除 Author Lab 独立数据库中的记录，绝不会删除或修改 Inkwell 中的任何原始作品文件。"
    )
  );

  for (const w of works) {
    if (labState.confirmDeleteWorkId === w.workId) {
      dangerCard.appendChild(
        h(
          "div",
          { className: "confirm-inline" },
          h("span", null, `确认删除作品「${w.workName}」在 Author Lab 中的全部记录？此操作不可撤销。`),
          h(
            "div",
            { className: "row" },
            h(
              "button",
              {
                type: "button",
                className: "quiet small",
                onClick: () => {
                  labState.confirmDeleteWorkId = null;
                  renderApp();
                },
              },
              "取消"
            ),
            h(
              "button",
              {
                type: "button",
                className: "danger small",
                onClick: () => void handleDeleteWork(w.workId),
              },
              "确认删除该作品数据"
            )
          )
        )
      );
    } else {
      dangerCard.appendChild(
        h(
          "div",
          { className: "setting-row" },
          h("span", null, `删除「${w.workName}」的插件数据`),
          h(
            "button",
            {
              type: "button",
              className: "danger small",
              onClick: () => {
                labState.confirmDeleteWorkId = w.workId;
                labState.confirmWipeAll = false;
                renderApp();
              },
            },
            "删除"
          )
        )
      );
    }
  }

  if (labState.confirmWipeAll) {
    dangerCard.appendChild(
      h(
        "div",
        { className: "confirm-inline" },
        h("span", null, "确认清空 Author Lab 全部本地数据（含所有作品记录、偏好对、反馈、设置与导出历史）？"),
        h(
          "div",
          { className: "row" },
          h(
            "button",
            {
              type: "button",
              className: "quiet small",
              onClick: () => {
                labState.confirmWipeAll = false;
                renderApp();
              },
            },
            "取消"
          ),
          h(
            "button",
            {
              type: "button",
              className: "danger small",
              onClick: () => void handleWipeAll(),
            },
            "确认清空全部数据"
          )
        )
      )
    );
  } else {
    dangerCard.appendChild(
      h(
        "div",
        { className: "setting-row" },
        h(
          "div",
          { className: "setting-info" },
          h("strong", null, "清空全部 Author Lab 数据"),
          h("span", null, "清空 SQLite 中全部 10 张业务表并恢复默认设置。")
        ),
        h(
          "button",
          {
            type: "button",
            className: "danger small",
            onClick: () => {
              labState.confirmWipeAll = true;
              labState.confirmDeleteWorkId = null;
              renderApp();
            },
          },
          "清空全部数据"
        )
      )
    );
  }
  container.appendChild(dangerCard);

  return container;
}

// ---------- Shell ----------

function renderHeader(): HTMLElement {
  const hostText = labState.host.connected
    ? labState.host.projectName
      ? `当前作品：${labState.host.projectName}`
      : "已连接 Inkwell 宿主"
    : "独立预览模式";
  return h(
    "header",
    { className: "lab-header" },
    h(
      "div",
      { className: "lab-brand" },
      h("h1", null, "作者实验室 · Author Lab"),
      h("span", { className: "lab-subtitle" }, "本地编辑轨迹与偏好数据工作台")
    ),
    h(
      "div",
      { className: "lab-header-meta" },
      badge(hostText, labState.host.connected ? "accent" : "warn"),
      badge("默认不联网", "good"),
      h(
        "button",
        {
          type: "button",
          className: "quiet small",
          disabled: !labState.host.connected || labState.loading,
          onClick: () => void loadTabData(labState.tab),
        },
        "刷新"
      )
    )
  );
}

function renderTabs(): HTMLElement {
  const tabBar = h("nav", { className: "lab-tabs", role: "tablist", ariaLabel: "作者实验室功能页面" });
  LAB_TABS.forEach((t, idx) => {
    const selected = labState.tab === t.id;
    tabBar.appendChild(
      h(
        "button",
        {
          type: "button",
          className: "lab-tab",
          role: "tab",
          ariaSelected: selected,
          tabIndex: selected ? 0 : -1,
          onClick: () => switchTab(t.id),
          onKeyDown: (ev) => {
            if (ev.key === "ArrowRight") {
              const next = LAB_TABS[(idx + 1) % LAB_TABS.length];
              switchTab(next.id);
            } else if (ev.key === "ArrowLeft") {
              const prev = LAB_TABS[(idx - 1 + LAB_TABS.length) % LAB_TABS.length];
              switchTab(prev.id);
            }
          },
        },
        t.label
      )
    );
  });
  return tabBar;
}

function renderApp(): void {
  if (!labRootEl) return;
  const scrollTop = labMainEl ? labMainEl.scrollTop : 0;
  clearNode(labRootEl);

  labRootEl.appendChild(renderHeader());
  labRootEl.appendChild(renderTabs());

  const main = h("main", { className: "lab-main" });
  if (!labState.host.connected) {
    main.appendChild(
      h(
        "div",
        { className: "lab-container" },
        h(
          "div",
          { className: "banner warn" },
          "当前处于独立开发/预览环境，未检测到 Inkwell 宿主消息通道。请在 Inkwell 的“作者实验室”面板中打开以连接本地插件后端与 SQLite 数据库。"
        ),
        h(
          "section",
          { className: "card" },
          h("div", { className: "card-head" }, h("h2", null, "Author Lab 功能模块（5 页）")),
          h(
            "p",
            { className: "card-desc" },
            "包含：概览、修改轨迹、历史版本（DOCX / Markdown / TXT 只读导入与 Inkwell 历史导入）、偏好数据（多维筛选与五向人工核对）、设置与导出（JSONL / JSON / CSV 预览与确定性导出）。本插件不包含模型训练功能。"
          )
        )
      )
    );
  } else if (labState.error) {
    main.appendChild(
      h(
        "div",
        { className: "lab-container" },
        h(
          "div",
          { className: "banner error", role: "alert" },
          h("span", null, `加载失败：${labState.error}`),
          h(
            "button",
            {
              type: "button",
              className: "quiet small",
              onClick: () => void loadTabData(labState.tab),
            },
            "重试"
          )
        )
      )
    );
  } else if (labState.loading && !labState.overview) {
    main.appendChild(h("div", { className: "lab-loading" }, "正在加载插件数据…"));
  } else if (labState.tab === "overview") {
    main.appendChild(renderOverviewPage());
  } else if (labState.tab === "trajectories") {
    main.appendChild(renderTrajectoriesPage());
  } else if (labState.tab === "history") {
    main.appendChild(renderHistoryPage());
  } else if (labState.tab === "pairs") {
    main.appendChild(renderPairsPage());
  } else {
    main.appendChild(renderSettingsPage());
  }

  labMainEl = main;
  labRootEl.appendChild(main);
  main.scrollTop = scrollTop;
}

function bootstrapLabUi(): void {
  labRootEl = document.getElementById("app");
  if (!labRootEl) return;

  initBridge(
    (ctx) => {
      labState.host = ctx;
      void loadTabData(labState.tab);
    },
    (theme) => {
      labState.host = { ...labState.host, theme };
    }
  );

  renderApp();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootstrapLabUi);
} else {
  bootstrapLabUi();
}
