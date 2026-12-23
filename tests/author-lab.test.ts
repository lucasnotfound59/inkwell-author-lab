import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { deflateRawSync } from "node:zlib";
import { alignDocuments } from "../server/alignment.ts";
import { computeAnalytics, getOverview, listPairs, listTrajectories } from "../server/analytics.ts";
import { classifyChange } from "../server/classifier.ts";
import { AuthorLabDb } from "../server/db.ts";
import { previewExport, runExport } from "../server/exporter.ts";
import { extractTextFromDocxBuffer, HistoricalImporter } from "../server/importers.ts";
import { activate, deactivate } from "../server/index.ts";
import { batchExcludePairs, restorePairs, reviewPair } from "../server/reviews.ts";
import { TrajectoryEngine } from "../server/trajectory.ts";
import { RPC_METHODS, type PluginContext, type PluginHostEvent, type PluginPermission } from "../shared/types.ts";

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), "author-lab-test-"));
}

function makeSimpleZip(entries: Array<{ name: string; content: string }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, "utf8");
    const raw = Buffer.from(e.content, "utf8");
    const comp = deflateRawSync(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    localParts.push(lh, nameBuf, comp);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    centralParts.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + comp.length;
  }
  const cdSize = centralParts.reduce((a, b) => a + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function createAuthorizedDb(dbPath = ":memory:", workId = "w_alpha", workName = "雾港测试"): AuthorLabDb {
  const db = new AuthorLabDb(dbPath);
  db.saveSettings({ captureEnabled: true, paused: false });
  db.setWorkAuth({
    workId,
    workName,
    allowHistoryImport: true,
    allowLiveCapture: true,
    allowTraining: true,
  });
  return db;
}

function createMockContext(opts: {
  storageDir: string;
  permissions?: PluginPermission[];
  docs?: Record<string, Record<string, string>>;
  snapshots?: Record<string, Record<string, Array<{ id: string; text: string; reason: string; created: number }>>>;
}): {
  ctx: PluginContext;
  rpc: Map<string, (params?: unknown) => Promise<unknown> | unknown>;
  emit: (event: PluginHostEvent) => void;
} {
  const perms = new Set<PluginPermission>(
    opts.permissions ?? ["documents.read", "revisions.read", "suggestions.read", "editing.subscribe", "plugin.storage"]
  );
  const rpc = new Map<string, (params?: unknown) => Promise<unknown> | unknown>();
  const handlers: Array<(e: PluginHostEvent) => void> = [];
  const docs = opts.docs ?? {};
  const snaps = opts.snapshots ?? {};

  const ctx: PluginContext = {
    pluginId: "author-lab",
    apiVersion: 1,
    permissions: {
      list: () => [...perms],
      has: (p) => perms.has(p),
      projectGrants: () =>
        Object.fromEntries(Object.keys(docs).map((id) => [id, { read: true, subscribe: true }])),
    },
    events: {
      on: (h) => {
        handlers.push(h as (e: PluginHostEvent) => void);
        return () => {
          const i = handlers.indexOf(h as (e: PluginHostEvent) => void);
          if (i >= 0) handlers.splice(i, 1);
        };
      },
    },
    documents: {
      listAuthorizedProjects: () => Object.keys(docs).map((id) => ({ id, name: `作品-${id}`, read: true, subscribe: true })),
      list: (projectId) => Object.keys(docs[projectId] ?? {}),
      read: (projectId, path) => ({ path, text: docs[projectId]?.[path] ?? "", hash: `h_${path}` }),
    },
    revisions: {
      list: () => [],
      get: () => ({ id: "r1", text: "" }),
      snapshots: (projectId, path) =>
        (snaps[projectId]?.[path] ?? []).map((s) => ({ id: s.id, reason: s.reason, created: s.created })),
      snapshotContent: (projectId, path, id) => {
        const hit = (snaps[projectId]?.[path] ?? []).find((s) => s.id === id);
        if (!hit) throw new Error("snapshot not found");
        return { id: hit.id, text: hit.text, created: hit.created };
      },
    },
    storage: {
      dir: opts.storageDir,
      info: () => ({ dir: opts.storageDir }),
    },
    ui: {
      registerRpc: (method, handler) => {
        rpc.set(method, handler);
      },
    },
  };

  return {
    ctx,
    rpc,
    emit: (event) => {
      for (const h of handlers) h(event);
    },
  };
}

describe("Author Lab database & privacy defaults", () => {
  it("creates all 10 required tables and enforces safe default settings", () => {
    const db = new AuthorLabDb(":memory:");
    const tables = db.listTables();
    const expected = [
      "author_feedback",
      "document_versions",
      "edit_events",
      "edit_trajectories",
      "export_history",
      "import_batches",
      "plugin_settings",
      "preference_pairs",
      "sample_reviews",
      "source_documents",
    ];
    for (const t of expected) {
      assert.ok(tables.includes(t), `Missing table ${t}`);
    }
    assert.equal(db.getUserVersion(), 1);

    const s = db.getSettings();
    assert.equal(s.captureEnabled, false);
    assert.equal(s.paused, false);
    assert.equal(s.crossWorkSharing, false);
    assert.equal(s.networkAllowed, false);
    assert.deepEqual(s.works, {});
    db.close();
  });

  it("degrades gracefully when plugin.storage permission is missing", async () => {
    const dir = makeTempDir();
    try {
      const { ctx, rpc } = createMockContext({
        storageDir: dir,
        permissions: ["documents.read"],
      });
      activate(ctx);
      const ov = (await rpc.get(RPC_METHODS.OVERVIEW_GET)!()) as { storageAvailable: boolean };
      assert.equal(ov.storageAvailable, false);
      assert.throws(() => rpc.get(RPC_METHODS.SETTINGS_SAVE)!({ captureEnabled: true }));
      deactivate();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Trajectory lifecycle & correlation", () => {
  it("stops capture when disabled, paused, or work is unauthorized", () => {
    const db = new AuthorLabDb(":memory:");
    const engine = new TrajectoryEngine(db);
    const propEvent: PluginHostEvent = {
      type: "suggestion.proposed",
      at: "2026-01-01T00:00:00Z",
      projectId: "w_unauth",
      path: "ch1.md",
      baseHash: "h1",
      documentVersion: "1",
      conversationId: "c1",
      entryId: "e1",
      provider: "p1",
      policy: "suggest",
      prompt: "润色",
      reply: "建议",
      reviews: [
        {
          id: "s1",
          line: 1,
          original: "夜色很沉。",
          replacement: "夜色压低了檐角。",
          from: 0,
          to: 5,
          paragraphFrom: 0,
          paragraphTo: 5,
          state: "pending",
          contextBefore: "",
          contextAfter: "",
        },
      ],
    };

    // Default disabled
    assert.equal(engine.handleEvent(propEvent).handled, false);

    // Enable globally but work still unauthorized -> blocked!
    db.saveSettings({ captureEnabled: true, paused: false });
    assert.equal(engine.handleEvent(propEvent).reason, "work_live_capture_unauthorized");

    // Authorize work then pause -> blocked!
    db.setWorkAuth({ workId: "w_unauth", workName: "测试", allowLiveCapture: true });
    db.saveSettings({ paused: true });
    assert.equal(engine.handleEvent(propEvent).reason, "capture_paused");

    // Unpause -> handled!
    db.saveSettings({ paused: false });
    assert.equal(engine.handleEvent(propEvent).handled, true);
    db.close();
  });

  it("handles accept, undo, redo, accept+edit, reject, reject+rewrite, and feedback without double counting", () => {
    const db = createAuthorizedDb();
    const engine = new TrajectoryEngine(db);
    const workId = "w_alpha";

    // Propose s_acc (accept -> undo -> redo -> author edit)
    engine.handleEvent({
      type: "suggestion.proposed",
      at: "2026-01-01T10:00:00Z",
      projectId: workId,
      path: "ch1.md",
      baseHash: "h0",
      documentVersion: "1",
      conversationId: "c1",
      entryId: "e1",
      provider: "p1",
      policy: "suggest",
      prompt: "调整节奏",
      reply: "建议",
      reviews: [
        {
          id: "s_acc",
          line: 1,
          original: "他站在门口很久。",
          replacement: "他倚在门框边沉默了许久。",
          from: 0,
          to: 8,
          paragraphFrom: 0,
          paragraphTo: 8,
          state: "pending",
          contextBefore: "风吹过长廊。",
          contextAfter: "走廊灯灭了。",
        },
        {
          id: "s_rej",
          line: 3,
          original: "灯油快干了。",
          replacement: "油灯摇曳着濒临熄灭。",
          from: 20,
          to: 26,
          paragraphFrom: 20,
          paragraphTo: 26,
          state: "pending",
          contextBefore: "她低下头。",
          contextAfter: "窗外起雾了。",
        },
      ],
    });

    // Accept -> Undo -> Redo
    engine.handleEvent({
      type: "suggestion.decided",
      at: "2026-01-01T10:00:05Z",
      projectId: workId,
      path: "ch1.md",
      suggestionId: "s_acc",
      decision: "accepted",
      afterText: "他倚在门框边沉默了许久。",
      from: 0,
      to: 12,
    });
    engine.handleEvent({
      type: "suggestion.decided",
      at: "2026-01-01T10:00:10Z",
      projectId: workId,
      path: "ch1.md",
      suggestionId: "s_acc",
      decision: "undone",
      afterText: "他站在门口很久。",
    });
    let activeAccPairs = listPairs(db, { workId }).items.filter((p) => !p.superseded);
    assert.equal(activeAccPairs.length, 0, "Undo must invalidate candidate pair");

    engine.handleEvent({
      type: "suggestion.decided",
      at: "2026-01-01T10:00:15Z",
      projectId: workId,
      path: "ch1.md",
      suggestionId: "s_acc",
      decision: "redone",
      afterText: "他倚在门框边沉默了许久。",
    });

    // Reject s_rej + feedback
    engine.handleEvent({
      type: "suggestion.decided",
      at: "2026-01-01T10:00:20Z",
      projectId: workId,
      path: "ch1.md",
      suggestionId: "s_rej",
      decision: "rejected",
    });
    engine.handleEvent({
      type: "suggestion.feedback",
      at: "2026-01-01T10:00:22Z",
      projectId: workId,
      path: "ch1.md",
      suggestionId: "s_rej",
      tags: ["过度解释", "原文更好"],
      note: "不需要渲染",
    });

    // Author edits accepted span & rewrites rejected span on save
    const prior = "他倚在门框边沉默了许久。        灯油快干了。";
    const next = "他靠门站了片刻。        灯芯见底了。";
    engine.handleEvent({
      type: "document.saved",
      at: "2026-01-01T10:01:00Z",
      projectId: workId,
      path: "ch1.md",
      priorHash: "h1",
      hash: "h2",
      priorText: prior,
      text: next,
      revisionIds: ["r1"],
      changes: [
        { from: 0, to: 8, deleted: "他倚在门框边沉默了许久。", inserted: "他靠门站了片刻。" },
        { from: 16, to: 22, deleted: "灯油快干了。", inserted: "灯芯见底了。" },
      ],
    });

    const trajs = listTrajectories(db, { workId }).items;
    const tAcc = trajs.find((t) => t.suggestionId === "s_acc")!;
    const tRej = trajs.find((t) => t.suggestionId === "s_rej")!;
    assert.equal(tAcc.lifecycleState, "accepted_author_edited");
    assert.equal(tRej.lifecycleState, "rejected_author_rewritten");
    assert.ok(tRej.feedback.length === 1 && tRej.feedback[0]!.tags.includes("过度解释"));

    activeAccPairs = listPairs(db, { workId }).items.filter((p) => !p.superseded);
    assert.equal(activeAccPairs.length, 2, "Only the 2 latest active pairs should remain unsuperseded");

    // Verify safe logging never leaks prose
    const serializedLogs = JSON.stringify(db.logs);
    assert.ok(!serializedLogs.includes("灯油"));
    assert.ok(!serializedLogs.includes("门框"));
    db.close();
  });

  it("handles offset shifting, duplicate sentence disambiguation, doc switch, and DB reopen persistence", () => {
    const dir = makeTempDir();
    const dbPath = join(dir, "author-lab.sqlite");
    try {
      let db = createAuthorizedDb(dbPath);
      let engine = new TrajectoryEngine(db);
      const docBase = "前文。他点点头。中段。他点点头。尾声。";

      // Unique sentence to shift
      const shiftBase = "开头。船靠岸了。结尾。";
      engine.handleEvent({
        type: "suggestion.proposed",
        at: "2026-01-01T11:00:00Z",
        projectId: "w_alpha",
        path: "shift.md",
        baseHash: "hs0",
        documentVersion: "1",
        conversationId: "c2",
        entryId: "e2",
        provider: "p1",
        policy: "suggest",
        prompt: "p",
        reply: "r",
        reviews: [
          {
            id: "s_shift",
            line: 1,
            original: "船靠岸了。",
            replacement: "旧渡船缓缓靠岸。",
            from: 3,
            to: 8,
            paragraphFrom: 0,
            paragraphTo: 11,
            state: "pending",
            contextBefore: "开头。",
            contextAfter: "结尾。",
          },
        ],
      });

      // Duplicate sentence with identical surrounding anchors -> MUST mark needs_review / low confidence!
      engine.handleEvent({
        type: "suggestion.proposed",
        at: "2026-01-01T11:00:05Z",
        projectId: "w_alpha",
        path: "dup.md",
        baseHash: "hd0",
        documentVersion: "1",
        conversationId: "c3",
        entryId: "e3",
        provider: "p1",
        policy: "suggest",
        prompt: "p",
        reply: "r",
        reviews: [
          {
            id: "s_dup",
            line: 1,
            original: "他点点头。",
            replacement: "他微微颔首。",
            from: 3,
            to: 8,
            paragraphFrom: 0,
            paragraphTo: docBase.length,
            state: "pending",
            contextBefore: "",
            contextAfter: "",
          },
        ],
      });

      // Insert prefix before "船靠岸了。"
      const inserted = "新增一段引子。";
      engine.handleEvent({
        type: "document.saved",
        at: "2026-01-01T11:01:00Z",
        projectId: "w_alpha",
        path: "shift.md",
        priorHash: "hs0",
        hash: "hs1",
        priorText: shiftBase,
        text: inserted + shiftBase,
        revisionIds: ["r_shift"],
        changes: [{ from: 0, to: inserted.length, deleted: "", inserted }],
      });

      // Save duplicate doc with unrelated edit
      engine.handleEvent({
        type: "document.saved",
        at: "2026-01-01T11:01:10Z",
        projectId: "w_alpha",
        path: "dup.md",
        priorHash: "hd0",
        hash: "hd1",
        priorText: docBase,
        text: docBase + "补记。",
        revisionIds: ["r_dup"],
        changes: [{ from: docBase.length, to: docBase.length + 3, deleted: "", inserted: "补记。" }],
      });

      // Doc switch stabilizes shift.md
      engine.handleEvent({
        type: "document.switched",
        at: "2026-01-01T11:02:00Z",
        projectId: "w_alpha",
        fromPath: "shift.md",
        toPath: "dup.md",
      });

      // Simulate restart by closing and reopening SQLite DB
      db.close();
      db = new AuthorLabDb(dbPath);
      engine = new TrajectoryEngine(db);

      const trajs = listTrajectories(db, { workId: "w_alpha" }).items;
      const tShift = trajs.find((t) => t.suggestionId === "s_shift")!;
      const tDup = trajs.find((t) => t.suggestionId === "s_dup")!;

      assert.equal(tShift.fromOffset, 3 + inserted.length);
      assert.equal(tShift.stabilizationBasis, "chapter_switch");
      assert.equal(tDup.correlationStatus, "needs_review");
      assert.equal(tDup.alignmentConfidence, "low");

      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Alignment, classifier, and deduplication", () => {
  it("detects 1:N split, N:1 merge, moved paragraph, and formatting-only edits", () => {
    const oldSplit = "她推开木门走进仓库。屋里堆满旧缆绳和潮湿的帆布。\n\n窗外起雾了。";
    const newSplit = "她推开木门走进仓库。\n\n屋里堆满旧缆绳和潮湿的帆布。\n\n窗外起雾了。";
    const splitRes = alignDocuments(oldSplit, newSplit);
    assert.ok(splitRes.some((x) => x.kind === "one_to_many_split"), "Should detect 1:N split");

    const mergeRes = alignDocuments(newSplit, oldSplit);
    assert.ok(mergeRes.some((x) => x.kind === "many_to_one_merge"), "Should detect N:1 merge");

    const oldMove = "第一段锚点内容保持不动。\n\n第二段将被移动到末尾。\n\n第三段也是锚点保持不动。";
    const newMove = "第一段锚点内容保持不动。\n\n第三段也是锚点保持不动。\n\n第二段将被移动到末尾。";
    const moveRes = alignDocuments(oldMove, newMove);
    assert.ok(moveRes.some((x) => x.kind === "moved"), "Should detect moved paragraph instead of delete+add");
    assert.ok(!moveRes.some((x) => x.kind === "deleted" || x.kind === "added"));

    const fmtRes = alignDocuments("她说：你好。", "她说，“你好！”");
    assert.equal(fmtRes[0]?.kind, "formatting_only");
  });

  it("classifies diverse change types with explainable reasons", () => {
    assert.equal(
      classifyChange({ originalText: "我走向港口，心里发慌。", revisedText: "他走向港口，心里发慌。" }).changeType,
      "narrative_pov"
    );
    assert.equal(
      classifyChange({ originalText: "三天后邮船抵达港口。", revisedText: "翌日清晨邮船抵达港口。" }).changeType,
      "timeline_fix"
    );
    assert.equal(
      classifyChange({ originalText: "他拿稳了的灯盏。", revisedText: "他拿稳了那盏灯。" }).changeType === "unknown",
      false
    );
    assert.equal(
      classifyChange({ originalText: "“别动！”他喊道。", revisedText: "“别动。”他压低声音说。" }).changeType,
      "dialogue_adjustment"
    );
    assert.equal(
      classifyChange({ originalText: "雾气散开了。", revisedText: "雾气，散开了！" }).changeType,
      "formatting_change"
    );
  });
});

describe("Historical import, DOCX safety, idempotency, cancel/resume, review, and export", () => {
  it("imports DOCX read-only and rejects XXE DTD/ENTITY payloads", () => {
    const validDocx = makeSimpleZip([
      {
        name: "word/document.xml",
        content: `<?xml version="1.0" encoding="UTF-8"?><w:document><w:body><w:p><w:r><w:t>第一章 雾灯</w:t></w:r></w:p><w:p><w:r><w:t>海风吹过石阶 &amp; 灯塔。</w:t></w:r></w:p></w:body></w:document>`,
      },
    ]);
    const text = extractTextFromDocxBuffer(validDocx);
    assert.ok(text.includes("第一章 雾灯"));
    assert.ok(text.includes("海风吹过石阶 & 灯塔。"));

    const xxeDocx = makeSimpleZip([
      {
        name: "word/document.xml",
        content: `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><w:document><w:p><w:t>&xxe;</w:t></w:p></w:document>`,
      },
    ]);
    assert.throws(() => extractTextFromDocxBuffer(xxeDocx), /DTD\/ENTITY/);

    const traversalDocx = makeSimpleZip([
      { name: "../evil.xml", content: "<w:document/>" },
      { name: "word/document.xml", content: "<w:document/>" },
    ]);
    assert.throws(() => extractTextFromDocxBuffer(traversalDocx), /不安全路径/);
  });

  it("supports idempotent multi-file import, cancel/resume checkpoints, and unconfirmed AI anti-bias guard", () => {
    const db = createAuthorizedDb();
    const importer = new HistoricalImporter(db);
    const items = [
      {
        clientId: "i1",
        fileName: "ch1_初稿.md",
        fileSize: 30,
        fileFormat: "md" as const,
        contentHash: "h1",
        workId: "w_alpha",
        workName: "雾港测试",
        chapterId: "ch1",
        chapterTitle: "第一章",
        versionLabel: "初稿",
        versionOrder: 1,
        sourceType: "author_original" as const,
        authorConfirmed: false,
        trainingAllowed: false,
        encoding: "utf8" as const,
        content: "傍晚海雾覆盖了码头。",
        charCount: 10,
        duplicateInDb: false,
        warnings: [],
      },
      {
        clientId: "i2",
        fileName: "ch1_ai.md",
        fileSize: 40,
        fileFormat: "md" as const,
        contentHash: "h2",
        workId: "w_alpha",
        workName: "雾港测试",
        chapterId: "ch1",
        chapterTitle: "第一章",
        versionLabel: "AI稿",
        versionOrder: 2,
        sourceType: "ai_unconfirmed" as const,
        authorConfirmed: false,
        trainingAllowed: false,
        encoding: "utf8" as const,
        content: "黄昏的浓雾彻底吞没了整座码头。",
        charCount: 15,
        duplicateInDb: false,
        warnings: [],
      },
      {
        clientId: "i3",
        fileName: "ch1_定稿.md",
        fileSize: 40,
        fileFormat: "md" as const,
        contentHash: "h3",
        workId: "w_alpha",
        workName: "雾港测试",
        chapterId: "ch1",
        chapterTitle: "第一章",
        versionLabel: "定稿",
        versionOrder: 3,
        sourceType: "author_revision" as const,
        authorConfirmed: true,
        trainingAllowed: false,
        encoding: "utf8" as const,
        content: "傍晚，海雾漫过石码头。",
        charCount: 11,
        duplicateInDb: false,
        warnings: [],
      },
    ];

    // Process 1 item, cancel, then resume to completion
    const started = importer.startBatch({ items, workId: "w_alpha", workName: "雾港测试", maxItems: 1 });
    assert.equal(started.batch.status, "pending");
    assert.equal(started.batch.cursorIndex, 1);

    const cancelled = importer.cancelBatch(started.batch.id);
    assert.equal(cancelled.batch.status, "cancelled");

    const resumed = importer.resumeBatch(started.batch.id);
    assert.equal(resumed.batch.status, "completed");
    assert.equal(resumed.batch.processedItems, 3);

    // Repeat import MUST be idempotent (skip all 3)
    const repeat = importer.startBatch({ items, workId: "w_alpha", workName: "雾港测试" });
    assert.equal(repeat.batch.skippedItems, 3);
    assert.equal(repeat.batch.pairsCreated, 0);

    // Anti-bias guard: unconfirmed AI pair MUST NOT have chosen text or trainingAllowed
    const pairs = listPairs(db, { workId: "w_alpha" }).items;
    const aiPair = pairs.find((p) => p.sourceType === "ai_unconfirmed")!;
    assert.equal(aiPair.chosenText, "");
    assert.equal(aiPair.authorConfirmed, false);
    assert.equal(aiPair.trainingAllowed, false);
    assert.equal(aiPair.reviewStatus, "needs_review");

    // Default preference export MUST contain 0 samples before explicit review!
    const defaultExp = runExport(db, { exportType: "preference_pairs", format: "jsonl", workId: "w_alpha" });
    assert.equal(defaultExp.sampleCount, 0);

    // Exclude & restore test
    const authorPair = pairs.find((p) => p.sourceType === "author_revision")!;
    batchExcludePairs(db, [authorPair.sampleId], "测试排除");
    assert.equal(listPairs(db, { workId: "w_alpha", reviewStatus: "excluded" }).total, 1);
    restorePairs(db, [authorPair.sampleId]);
    assert.equal(listPairs(db, { workId: "w_alpha", reviewStatus: "excluded" }).total, 0);

    // Explicit author confirmation allows export + deterministic reproducibility
    reviewPair(db, {
      sampleId: authorPair.sampleId,
      reviewStatus: "confirmed",
      preferenceLabel: "revised_better",
      trainingAllowed: true,
      reviewNote: "确认有效",
    });

    const pvw = previewExport(db, { exportType: "preference_pairs", format: "jsonl", workId: "w_alpha" });
    assert.equal(pvw.sampleCount, 1);

    const exp1 = runExport(db, { exportType: "preference_pairs", format: "jsonl", workId: "w_alpha" });
    const exp2 = runExport(db, { exportType: "preference_pairs", format: "jsonl", workId: "w_alpha" });
    assert.equal(exp1.sha256, exp2.sha256, "Export must be byte-for-byte deterministic");
    assert.equal(exp1.determinismKey, exp2.determinismKey);

    const csvExp = runExport(db, { exportType: "preference_pairs", format: "csv", workId: "w_alpha" });
    assert.ok(csvExp.content.includes("sample_id,group_id"));

    // metadata_only export MUST contain ZERO prose!
    const metaExp = runExport(db, { exportType: "metadata_only", format: "json", workId: "w_alpha" });
    assert.ok(!metaExp.content.includes("海雾"));
    assert.ok(!metaExp.content.includes("石码头"));
    assert.ok(!metaExp.content.includes("确认有效"));

    // Cross-work isolation check
    const otherDbCount = listPairs(db, { workId: "w_other" }).total;
    assert.equal(otherDbCount, 0);

    // Analytics & overview sanity
    const ov = getOverview(db, "/tmp/test", "w_alpha");
    assert.equal(ov.confirmedPairsCount, 1);
    assert.equal(ov.trainingEligibleCount, 1);
    const analytics = computeAnalytics(db, { workId: "w_alpha" });
    assert.equal(analytics.totalPairs, 2);

    // Single work delete leaves zero records for w_alpha
    db.deleteWorkData("w_alpha");
    assert.equal(listPairs(db, { workId: "w_alpha" }).total, 0);

    // Full wipe
    db.setWorkAuth({ workId: "w_temp", workName: "临时", allowLiveCapture: true });
    db.wipeAllData();
    assert.deepEqual(db.getSettings().works, {});
    db.close();
  });

  it("imports Inkwell snapshots through PluginContext RPC end-to-end", async () => {
    const dir = makeTempDir();
    try {
      const { ctx, rpc } = createMockContext({
        storageDir: dir,
        docs: {
          proj_1: { "chapters/01.md": "夜风吹过灯塔，钟声响了两下。" },
        },
        snapshots: {
          proj_1: {
            "chapters/01.md": [
              { id: "snap_1", reason: "初稿保存", created: 1700000000000, text: "夜风吹过灯塔，钟声响了。" },
            ],
          },
        },
      });
      activate(ctx);
      const res = (await rpc.get(RPC_METHODS.IMPORT_FROM_INKWELL)!({
        projectId: "proj_1",
        projectName: "测试项目",
        paths: ["chapters/01.md"],
        sourceType: "author_revision",
      })) as { batch: { status: string; pairsCreated: number } };

      assert.equal(res.batch.status, "completed");
      assert.ok(res.batch.pairsCreated >= 1);
      deactivate();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("includes full end day for YYYY-MM-DD `to` filter, hashes date bounds in determinismKey, and guards relaxed export", () => {
    const db = createAuthorizedDb();
    const importer = new HistoricalImporter(db);
    importer.startBatch({
      workId: "w_alpha",
      workName: "雾港测试",
      items: [
        {
          clientId: "d1",
          fileName: "ch1_v1.md",
          fileSize: 20,
          fileFormat: "md",
          contentHash: "dh1",
          workId: "w_alpha",
          workName: "雾港测试",
          chapterId: "ch1",
          chapterTitle: "第一章",
          versionLabel: "初稿",
          versionOrder: 1,
          sourceType: "author_original",
          authorConfirmed: false,
          trainingAllowed: false,
          encoding: "utf8",
          content: "灯塔在雾中亮着。",
          charCount: 8,
          duplicateInDb: false,
          warnings: [],
        },
        {
          clientId: "d2",
          fileName: "ch1_v2.md",
          fileSize: 24,
          fileFormat: "md",
          contentHash: "dh2",
          workId: "w_alpha",
          workName: "雾港测试",
          chapterId: "ch1",
          chapterTitle: "第一章",
          versionLabel: "二稿",
          versionOrder: 2,
          sourceType: "author_revision",
          authorConfirmed: true,
          trainingAllowed: false,
          encoding: "utf8",
          content: "灯塔在浓雾里亮着。",
          charCount: 9,
          duplicateInDb: false,
          warnings: [],
        },
      ],
    });

    const pair = listPairs(db, { workId: "w_alpha" }).items[0]!;
    db.db
      .prepare("UPDATE preference_pairs SET created_at = ? WHERE sample_id = ?")
      .run("2026-01-10T18:30:00.000Z", pair.sampleId);

    // Date-only `to` must include entries created at 18:30 UTC on that date
    assert.equal(listPairs(db, { workId: "w_alpha", to: "2026-01-10" }).total, 1);
    assert.equal(computeAnalytics(db, { workId: "w_alpha", to: "2026-01-10" }).totalPairs, 1);

    // Confirm and verify determinismKey changes with `from`/`to`
    reviewPair(db, {
      sampleId: pair.sampleId,
      reviewStatus: "confirmed",
      preferenceLabel: "revised_better",
      trainingAllowed: true,
    });
    const pAll = previewExport(db, { exportType: "preference_pairs", format: "jsonl", workId: "w_alpha" });
    const pBounded = previewExport(db, {
      exportType: "preference_pairs",
      format: "jsonl",
      workId: "w_alpha",
      from: "2026-01-01",
      to: "2026-01-10",
    });
    assert.equal(pBounded.sampleCount, 1);
    assert.notEqual(pAll.determinismKey, pBounded.determinismKey);

    // Non-binary ("both_acceptable") clears chosen/rejected -> relaxed export MUST still exclude it
    reviewPair(db, {
      sampleId: pair.sampleId,
      reviewStatus: "confirmed",
      preferenceLabel: "both_acceptable",
      trainingAllowed: true,
    });
    const relaxed = runExport(db, {
      exportType: "preference_pairs",
      format: "jsonl",
      workId: "w_alpha",
      includeUnconfirmed: true,
      includeWeakLabels: true,
    });
    assert.equal(relaxed.sampleCount, 0);

    // Trajectory export `to` date-only bound
    const engine = new TrajectoryEngine(db);
    engine.handleEvent({
      type: "suggestion.proposed",
      at: "2026-01-10T20:15:00.000Z",
      projectId: "w_alpha",
      path: "ch1.md",
      baseHash: "h0",
      documentVersion: "1",
      conversationId: "c_date",
      entryId: "e_date",
      provider: "p1",
      policy: "suggest",
      prompt: "p",
      reply: "r",
      reviews: [
        {
          id: "s_date",
          line: 1,
          original: "风停了。",
          replacement: "海风骤歇。",
          from: 0,
          to: 4,
          paragraphFrom: 0,
          paragraphTo: 4,
          state: "pending",
          contextBefore: "",
          contextAfter: "",
        },
      ],
    });
    const trajExp = previewExport(db, {
      exportType: "full_trajectories",
      format: "jsonl",
      workId: "w_alpha",
      to: "2026-01-10",
    });
    assert.equal(trajExp.sampleCount, 1);
    db.close();
  });
});
