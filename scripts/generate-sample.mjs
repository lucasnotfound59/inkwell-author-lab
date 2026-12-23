import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AuthorLabDb } from "../server/db.ts";
import { runExport } from "../server/exporter.ts";
import { HistoricalImporter } from "../server/importers.ts";
import { listPairs } from "../server/analytics.ts";
import { reviewPair } from "../server/reviews.ts";
import { TrajectoryEngine } from "../server/trajectory.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = join(ROOT, "docs", "samples");

// 100% fictional Chinese sample story: 《雾灯站》 (coastal fog & lighthouse novella)
function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const db = new AuthorLabDb(":memory:");
  const workId = "w_fog_lighthouse";
  const workName = "雾灯站（虚构示例）";

  db.saveSettings({ captureEnabled: true, paused: false });
  db.setWorkAuth({
    workId,
    workName,
    allowHistoryImport: true,
    allowLiveCapture: true,
    allowTraining: true,
  });

  const importer = new HistoricalImporter(db);
  const draft1 = [
    "# 第一章 潮汐钟",
    "",
    "傍晚的海雾从防波堤那边漫过来，把整座石码头盖住了。",
    "",
    "林澄站在值班室门口，手里攥着那只生锈的黄铜哨子，心里非常紧张，不知道今晚的邮船还能不能准时靠岸。",
    "",
    "“风向变了，”老周抬头看了一眼潮汐钟，“三号航标的灯芯大概又受潮了。”",
    "",
    "他合上值班日志，沿着窄石梯往上走。",
  ].join("\n");

  const draft2 = [
    "# 第一章 潮汐钟",
    "",
    "傍晚的海雾越过防波堤，将整座石码头吞进一片灰白。",
    "",
    "林澄倚在值班室门框边，拇指反复摩挲着生锈的黄铜哨子。",
    "她没问邮船几点到，只盯着窗玻璃上慢慢滑落的水痕。",
    "",
    "“风转北了，”老周瞥了一眼潮汐钟，“三号航标怕是又暗了一半。”",
    "",
    "他合上值班日志，沿着窄石梯往上走。",
  ].join("\n");

  importer.startBatch({
    workId,
    workName,
    items: [
      {
        clientId: "sample_v1",
        fileName: "第一章_初稿.md",
        fileSize: draft1.length,
        fileFormat: "md",
        contentHash: "sample1",
        workId,
        workName,
        chapterId: "ch_01",
        chapterTitle: "第一章 潮汐钟",
        versionLabel: "初稿",
        versionOrder: 1,
        sourceType: "author_original",
        authorConfirmed: true,
        trainingAllowed: false,
        encoding: "utf8",
        content: draft1,
        charCount: draft1.length,
        duplicateInDb: false,
        warnings: [],
      },
      {
        clientId: "sample_v2",
        fileName: "第一章_二稿.md",
        fileSize: draft2.length,
        fileFormat: "md",
        contentHash: "sample2",
        workId,
        workName,
        chapterId: "ch_01",
        chapterTitle: "第一章 潮汐钟",
        versionLabel: "二稿",
        versionOrder: 2,
        sourceType: "author_revision",
        authorConfirmed: true,
        trainingAllowed: false,
        encoding: "utf8",
        content: draft2,
        charCount: draft2.length,
        duplicateInDb: false,
        warnings: [],
      },
    ],
  });

  // Explicitly confirm the imported pairs so the sample preference-pairs.jsonl is populated
  const importedPairs = listPairs(db, { workId }).items;
  for (const p of importedPairs) {
    if (p.preferenceLabel === "revised_better" || p.preferenceLabel === "original_better") {
      reviewPair(db, {
        sampleId: p.sampleId,
        reviewStatus: "confirmed",
        preferenceLabel: p.preferenceLabel,
        trainingAllowed: true,
        reviewNote: "虚构示例人工确认样本",
      });
    }
  }

  // Simulate one realistic live suggestion lifecycle (proposed -> accepted -> author edited + feedback)
  const traj = new TrajectoryEngine(db);
  const liveText0 = "夜雨打在玻璃罩上，他决定立刻下楼查看备用灯油。";
  const suggested = "夜雨急促地敲打着玻璃罩，他心头一紧，决定马上冲下楼梯去检查备用灯油。";
  const authorFinal = "夜雨敲在玻璃罩上，他拎起提灯下了楼梯。";

  traj.handleEvent({
    type: "suggestion.proposed",
    at: "2026-01-10T10:00:00.000Z",
    projectId: workId,
    path: "chapters/ch02.md",
    baseHash: "h0",
    documentVersion: "1",
    conversationId: "conv_sample_01",
    entryId: "entry_01",
    provider: "example-provider",
    model: "example-model",
    policy: "suggest",
    prompt: "润色这一句的画面节奏",
    reply: "建议增强紧迫感",
    reviews: [
      {
        id: "sug_sample_01",
        line: 1,
        original: liveText0,
        replacement: suggested,
        from: 0,
        to: liveText0.length,
        paragraphFrom: 0,
        paragraphTo: liveText0.length,
        state: "pending",
        contextBefore: "风声压低了潮声。",
        contextAfter: "楼梯间弥漫着煤油味。",
      },
    ],
  });

  traj.handleEvent({
    type: "suggestion.decided",
    at: "2026-01-10T10:00:30.000Z",
    projectId: workId,
    path: "chapters/ch02.md",
    suggestionId: "sug_sample_01",
    decision: "accepted",
    beforeText: liveText0,
    afterText: suggested,
    from: 0,
    to: suggested.length,
  });

  traj.handleEvent({
    type: "suggestion.feedback",
    at: "2026-01-10T10:00:45.000Z",
    projectId: workId,
    path: "chapters/ch02.md",
    suggestionId: "sug_sample_01",
    tags: ["过度解释", "修改过多"],
    note: "留白更克制",
  });

  traj.handleEvent({
    type: "document.saved",
    at: "2026-01-10T10:01:20.000Z",
    projectId: workId,
    path: "chapters/ch02.md",
    priorHash: "h1",
    hash: "h2",
    priorText: suggested,
    text: authorFinal,
    revisionIds: ["rev_sample_01"],
    changes: [{ from: 0, to: authorFinal.length, deleted: suggested, inserted: authorFinal }],
  });

  const livePairs = listPairs(db, { workId }).items.filter((p) => p.originKind === "live" && !p.superseded);
  for (const lp of livePairs) {
    reviewPair(db, {
      sampleId: lp.sampleId,
      reviewStatus: "confirmed",
      preferenceLabel: "revised_better",
      trainingAllowed: true,
      reviewNote: "作者二次收敛改写",
    });
  }

  const prefExp = runExport(db, { exportType: "preference_pairs", format: "jsonl", workId });
  const trajExp = runExport(db, { exportType: "full_trajectories", format: "jsonl", workId });
  const metaExp = runExport(db, { exportType: "metadata_only", format: "json", workId });

  writeFileSync(join(OUT_DIR, "preference-pairs.jsonl"), prefExp.content, "utf8");
  writeFileSync(join(OUT_DIR, "trajectories.jsonl"), trajExp.content, "utf8");
  writeFileSync(join(OUT_DIR, "metadata-only.json"), metaExp.content, "utf8");

  db.close();
  process.stdout.write(
    `Generated fictional samples: ${prefExp.sampleCount} preference pairs, ${trajExp.sampleCount} trajectories, ${metaExp.sampleCount} metadata records.\n`
  );
}

main();
