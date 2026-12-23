import { join } from "node:path";
import {
  RPC_METHODS,
  type ExportOptions,
  type ImportFileInput,
  type ImportStagingItem,
  type PairFilter,
  type PairReviewInput,
  type PluginContext,
  type PluginHostEvent,
  type PluginSettings,
  type TrajectoryFilter,
  type VersionSourceType,
} from "../shared/types.ts";
import {
  computeAnalytics,
  getOverview,
  getPair,
  getTrajectory,
  listPairs,
  listTrajectories,
} from "./analytics.ts";
import { AuthorLabDb, createDefaultSettings } from "./db.ts";
import { listExportHistory, previewExport, runExport } from "./exporter.ts";
import { HistoricalImporter } from "./importers.ts";
import { batchExcludePairs, restorePairs, reviewPair } from "./reviews.ts";
import { TrajectoryEngine } from "./trajectory.ts";

let activeDb: AuthorLabDb | null = null;
let unsubscribeEvents: (() => void) | null = null;

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function requireString(obj: Record<string, unknown>, key: string): string {
  const val = obj[key];
  if (typeof val !== "string" || !val.trim()) {
    throw new Error(`缺少必需参数：${key}`);
  }
  return val;
}

export function activate(ctx: PluginContext): void {
  // Clean up any previous activation in the same worker
  deactivate();

  const hasStorage = ctx.permissions.has("plugin.storage") && Boolean(ctx.storage?.dir);
  if (!hasStorage) {
    // Gracefully degrade when plugin.storage is not granted — never crash the host!
    const storageError = () => {
      throw new Error("Author Lab 需要 plugin.storage 权限才能保存本地数据库。");
    };
    ctx.ui.registerRpc(RPC_METHODS.OVERVIEW_GET, () => ({
      worksCount: 0,
      chaptersCount: 0,
      documentsCount: 0,
      versionsCount: 0,
      rawEventsCount: 0,
      trajectoriesCount: 0,
      candidatePairsCount: 0,
      confirmedPairsCount: 0,
      needsReviewCount: 0,
      excludedCount: 0,
      duplicateCount: 0,
      trainingEligibleCount: 0,
      storageDir: "",
      storageAvailable: false,
      settings: createDefaultSettings(),
      works: [],
      analytics: {
        totalPairs: 0,
        activePairs: 0,
        lengthDistribution: { longer: 0, shorter: 0, equal: 0 },
        outcomeDistribution: {},
        chapterDistribution: [],
        changeTypeDistribution: [],
        sourceDistribution: [],
        aiParticipationRatio: 0,
        explicitFeedbackRatio: 0,
        implicitOnlyRatio: 0,
        duplicateRate: 0,
        lowConfidenceRate: 0,
        confirmedRate: 0,
        warnings: ["缺少 plugin.storage 权限，插件当前处于只读受限状态。"],
      },
    }));
    for (const method of Object.values(RPC_METHODS)) {
      if (method === RPC_METHODS.OVERVIEW_GET) continue;
      if (method === RPC_METHODS.SETTINGS_GET) {
        ctx.ui.registerRpc(method, () => createDefaultSettings());
      } else {
        ctx.ui.registerRpc(method, storageError);
      }
    }
    return;
  }

  const dbPath = join(ctx.storage.dir, "author-lab.sqlite");
  const db = new AuthorLabDb(dbPath);
  const trajectory = new TrajectoryEngine(db);
  const importer = new HistoricalImporter(db);
  activeDb = db;

  if (ctx.permissions.has("editing.subscribe")) {
    unsubscribeEvents = ctx.events.on((event: PluginHostEvent) => {
      try {
        trajectory.handleEvent(event);
      } catch (err) {
        db.safeLog("error", "event.handlerFailed", {
          type: event.type,
          message: err instanceof Error ? err.message.slice(0, 120) : "unknown",
        });
      }
    });
  }

  ctx.ui.registerRpc(RPC_METHODS.OVERVIEW_GET, (params) => {
    const p = asRecord(params);
    const workId = typeof p.workId === "string" && p.workId.trim() ? p.workId.trim() : undefined;
    return getOverview(db, ctx.storage.dir, workId);
  });

  ctx.ui.registerRpc(RPC_METHODS.SETTINGS_GET, () => db.getSettings());

  ctx.ui.registerRpc(RPC_METHODS.SETTINGS_SAVE, (params) => {
    const p = asRecord(params);
    const patch: Partial<Pick<PluginSettings, "captureEnabled" | "paused" | "crossWorkSharing" | "defaultSourceType">> = {};
    if (typeof p.captureEnabled === "boolean") patch.captureEnabled = p.captureEnabled;
    if (typeof p.paused === "boolean") patch.paused = p.paused;
    if (typeof p.crossWorkSharing === "boolean") patch.crossWorkSharing = p.crossWorkSharing;
    if (typeof p.defaultSourceType === "string") {
      patch.defaultSourceType = p.defaultSourceType as VersionSourceType;
    }
    return db.saveSettings(patch);
  });

  ctx.ui.registerRpc(RPC_METHODS.SETTINGS_WORK_AUTH, (params) => {
    const p = asRecord(params);
    const workId = requireString(p, "workId");
    return db.setWorkAuth({
      workId,
      workName: typeof p.workName === "string" ? p.workName : undefined,
      allowHistoryImport: typeof p.allowHistoryImport === "boolean" ? p.allowHistoryImport : undefined,
      allowLiveCapture: typeof p.allowLiveCapture === "boolean" ? p.allowLiveCapture : undefined,
      allowTraining: typeof p.allowTraining === "boolean" ? p.allowTraining : undefined,
    });
  });

  ctx.ui.registerRpc(RPC_METHODS.HOST_AUTHORIZED_PROJECTS, async () => {
    if (!ctx.permissions.has("documents.read")) {
      return { projects: [] };
    }
    const grants = ctx.permissions.projectGrants();
    const list = await ctx.documents.listAuthorizedProjects();
    const projects = [];
    for (const proj of list) {
      const grant = grants[proj.id] ?? {};
      let docs: string[] = [];
      try {
        const listed = await ctx.documents.list(proj.id);
        docs = listed.map((item) => (typeof item === "string" ? item : item.path));
      } catch {
        docs = [];
      }
      projects.push({
        id: proj.id,
        name: proj.name,
        read: Boolean(proj.read ?? grant.read ?? true),
        subscribe: Boolean(proj.subscribe ?? grant.subscribe ?? false),
        documents: docs,
      });
    }
    return { projects };
  });

  ctx.ui.registerRpc(RPC_METHODS.TRAJECTORIES_LIST, (params) => {
    return listTrajectories(db, (params ?? {}) as TrajectoryFilter);
  });

  ctx.ui.registerRpc(RPC_METHODS.TRAJECTORIES_GET, (params) => {
    const p = asRecord(params);
    return getTrajectory(db, requireString(p, "id"));
  });

  ctx.ui.registerRpc(RPC_METHODS.IMPORT_SUGGEST, (params) => {
    const p = asRecord(params);
    const files = Array.isArray(p.files) ? (p.files as ImportFileInput[]) : [];
    return importer.suggestImport({
      files,
      workId: typeof p.workId === "string" ? p.workId : undefined,
      workName: typeof p.workName === "string" ? p.workName : undefined,
    });
  });

  ctx.ui.registerRpc(RPC_METHODS.IMPORT_START, (params) => {
    const p = asRecord(params);
    const items = Array.isArray(p.items) ? (p.items as ImportStagingItem[]) : [];
    return importer.startBatch({
      items,
      workId: typeof p.workId === "string" ? p.workId : undefined,
      workName: typeof p.workName === "string" ? p.workName : undefined,
      maxItems: typeof p.maxItems === "number" ? p.maxItems : undefined,
    });
  });

  ctx.ui.registerRpc(RPC_METHODS.IMPORT_FROM_INKWELL, async (params) => {
    const p = asRecord(params);
    const projectId = requireString(p, "projectId");
    const paths = Array.isArray(p.paths) ? p.paths.filter((x): x is string => typeof x === "string") : [];
    return importer.importFromInkwell(ctx, {
      projectId,
      projectName: typeof p.projectName === "string" ? p.projectName : undefined,
      paths,
      sourceType: typeof p.sourceType === "string" ? (p.sourceType as VersionSourceType) : undefined,
      authorConfirmed: typeof p.authorConfirmed === "boolean" ? p.authorConfirmed : false,
      trainingAllowed: typeof p.trainingAllowed === "boolean" ? p.trainingAllowed : false,
    });
  });

  ctx.ui.registerRpc(RPC_METHODS.IMPORT_BATCHES, (params) => {
    const p = asRecord(params);
    const workId = typeof p.workId === "string" && p.workId.trim() ? p.workId.trim() : undefined;
    return { items: importer.listBatches(workId) };
  });

  ctx.ui.registerRpc(RPC_METHODS.IMPORT_CANCEL, (params) => {
    const p = asRecord(params);
    return importer.cancelBatch(requireString(p, "batchId"));
  });

  ctx.ui.registerRpc(RPC_METHODS.IMPORT_RESUME, (params) => {
    const p = asRecord(params);
    return importer.resumeBatch(
      requireString(p, "batchId"),
      typeof p.maxItems === "number" ? p.maxItems : undefined
    );
  });

  ctx.ui.registerRpc(RPC_METHODS.PAIRS_LIST, (params) => {
    return listPairs(db, (params ?? {}) as PairFilter);
  });

  ctx.ui.registerRpc(RPC_METHODS.PAIRS_GET, (params) => {
    const p = asRecord(params);
    return getPair(db, requireString(p, "sampleId"));
  });

  ctx.ui.registerRpc(RPC_METHODS.PAIRS_REVIEW, (params) => {
    const p = asRecord(params) as unknown as PairReviewInput;
    const pair = reviewPair(db, p);
    return { pair };
  });

  ctx.ui.registerRpc(RPC_METHODS.PAIRS_BATCH_EXCLUDE, (params) => {
    const p = asRecord(params);
    const sampleIds = Array.isArray(p.sampleIds)
      ? p.sampleIds.filter((x): x is string => typeof x === "string")
      : [];
    const reason = typeof p.reason === "string" ? p.reason : "批量排除";
    return batchExcludePairs(db, sampleIds, reason);
  });

  ctx.ui.registerRpc(RPC_METHODS.PAIRS_RESTORE, (params) => {
    const p = asRecord(params);
    const sampleIds = Array.isArray(p.sampleIds)
      ? p.sampleIds.filter((x): x is string => typeof x === "string")
      : [];
    return restorePairs(db, sampleIds);
  });

  ctx.ui.registerRpc(RPC_METHODS.ANALYTICS_GET, (params) => {
    const p = asRecord(params);
    return computeAnalytics(db, {
      workId: typeof p.workId === "string" && p.workId.trim() ? p.workId.trim() : undefined,
      from: typeof p.from === "string" ? p.from : undefined,
      to: typeof p.to === "string" ? p.to : undefined,
    });
  });

  ctx.ui.registerRpc(RPC_METHODS.EXPORT_PREVIEW, (params) => {
    return previewExport(db, params as ExportOptions);
  });

  ctx.ui.registerRpc(RPC_METHODS.EXPORT_RUN, (params) => {
    return runExport(db, params as ExportOptions);
  });

  ctx.ui.registerRpc(RPC_METHODS.EXPORT_HISTORY, (params) => {
    const p = asRecord(params);
    const workId = typeof p.workId === "string" && p.workId.trim() ? p.workId.trim() : undefined;
    return { items: listExportHistory(db, workId) };
  });

  ctx.ui.registerRpc(RPC_METHODS.DATA_DELETE_WORK, (params) => {
    const p = asRecord(params);
    if (p.confirm !== true) {
      throw new Error("删除作品数据需要明确确认（confirm: true）。");
    }
    return db.deleteWorkData(requireString(p, "workId"));
  });

  ctx.ui.registerRpc(RPC_METHODS.DATA_WIPE_ALL, (params) => {
    const p = asRecord(params);
    if (p.confirm !== true) {
      throw new Error("清空全部数据需要明确确认（confirm: true）。");
    }
    return db.wipeAllData();
  });
}

export function deactivate(): void {
  if (unsubscribeEvents) {
    try {
      unsubscribeEvents();
    } catch {
      // ignore
    }
    unsubscribeEvents = null;
  }
  if (activeDb) {
    try {
      activeDb.close();
    } catch {
      // ignore
    }
    activeDb = null;
  }
}
