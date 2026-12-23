import type { AlignmentKind, ConfidenceLevel } from "../shared/types.ts";
import {
  splitParagraphs,
  stripFormattingAndPunctuation,
  textSimilarity,
  type TextParagraph,
} from "./utils.ts";

export interface AlignedChangeItem {
  kind: AlignmentKind;
  confidence: ConfidenceLevel;
  needsReview: boolean;
  chapterTitle: string;
  sceneIndex: number;
  oldParagraphIndices: number[];
  newParagraphIndices: number[];
  originalText: string;
  revisedText: string;
  contextBefore: string;
  contextAfter: string;
  similarity: number;
  note: string;
}

interface BlockSection {
  chapterTitle: string;
  sceneIndex: number;
  paragraphs: TextParagraph[];
}

function segmentIntoBlocks(text: string): BlockSection[] {
  const paragraphs = splitParagraphs(text);
  const blocks: BlockSection[] = [];
  let chapterTitle = "";
  let sceneIndex = 0;
  let current: TextParagraph[] = [];

  const flush = () => {
    if (current.length > 0) {
      blocks.push({ chapterTitle, sceneIndex, paragraphs: current });
      current = [];
    }
  };

  for (const p of paragraphs) {
    if (p.isHeading) {
      flush();
      chapterTitle = p.text.replace(/^#+\s*/, "").trim();
      sceneIndex = 0;
      continue;
    }
    if (p.isSceneBreak) {
      flush();
      sceneIndex += 1;
      continue;
    }
    current.push(p);
  }
  flush();
  return blocks;
}

function getNeighborContext(paras: TextParagraph[], firstIdx: number, lastIdx: number): { before: string; after: string } {
  const before = firstIdx > 0 ? paras[firstIdx - 1]!.text.slice(-160) : "";
  const after = lastIdx >= 0 && lastIdx + 1 < paras.length ? paras[lastIdx + 1]!.text.slice(0, 160) : "";
  return { before, after };
}

interface AnchorPair {
  oldPos: number;
  newPos: number;
}

/**
 * Finds an ordered set of exact-fingerprint matching anchors (LIS over matched indices).
 * Unmatched exact fingerprints at out-of-order positions are detected separately as `moved`.
 */
function findExactAnchors(oldParas: TextParagraph[], newParas: TextParagraph[]): {
  anchors: AnchorPair[];
  movedPairs: AnchorPair[];
} {
  const newByFp = new Map<string, number[]>();
  for (let j = 0; j < newParas.length; j += 1) {
    const fp = newParas[j]!.fingerprint;
    const arr = newByFp.get(fp);
    if (arr) arr.push(j);
    else newByFp.set(fp, [j]);
  }

  // Pair identical fingerprints greedily to form candidate matches
  const usedNew = new Set<number>();
  const matches: AnchorPair[] = [];
  for (let i = 0; i < oldParas.length; i += 1) {
    const fp = oldParas[i]!.fingerprint;
    const candidates = newByFp.get(fp);
    if (!candidates) continue;
    const pick = candidates.find((j) => !usedNew.has(j));
    if (pick !== undefined) {
      usedNew.add(pick);
      matches.push({ oldPos: i, newPos: pick });
    }
  }

  if (matches.length === 0) {
    return { anchors: [], movedPairs: [] };
  }

  // Longest Increasing Subsequence by newPos
  const dp = new Array<number>(matches.length).fill(1);
  const prev = new Array<number>(matches.length).fill(-1);
  let bestLen = 1;
  let bestIdx = 0;
  for (let i = 0; i < matches.length; i += 1) {
    for (let j = 0; j < i; j += 1) {
      if (matches[j]!.newPos < matches[i]!.newPos && dp[j]! + 1 > dp[i]!) {
        dp[i] = dp[j]! + 1;
        prev[i] = j;
      }
    }
    if (dp[i]! > bestLen) {
      bestLen = dp[i]!;
      bestIdx = i;
    }
  }

  const anchorIndices = new Set<number>();
  let cur = bestIdx;
  while (cur !== -1) {
    anchorIndices.add(cur);
    cur = prev[cur]!;
  }

  const anchors: AnchorPair[] = [];
  const movedPairs: AnchorPair[] = [];
  for (let i = 0; i < matches.length; i += 1) {
    if (anchorIndices.has(i)) anchors.push(matches[i]!);
    else movedPairs.push(matches[i]!);
  }
  anchors.sort((a, b) => a.oldPos - b.oldPos);
  return { anchors, movedPairs };
}

function alignGap(
  oldParas: TextParagraph[],
  newParas: TextParagraph[],
  oldSlice: TextParagraph[],
  newSlice: TextParagraph[],
  oldStart: number,
  newStart: number,
  chapterTitle: string,
  sceneIndex: number,
  movedOldSet: Set<number>,
  movedNewSet: Set<number>
): AlignedChangeItem[] {
  const results: AlignedChangeItem[] = [];

  const oItems = oldSlice
    .map((p, idx) => ({ p, pos: oldStart + idx }))
    .filter((item) => !movedOldSet.has(item.pos));
  const nItems = newSlice
    .map((p, idx) => ({ p, pos: newStart + idx }))
    .filter((item) => !movedNewSet.has(item.pos));

  if (oItems.length === 0 && nItems.length === 0) return results;

  if (oItems.length === 0) {
    for (const ni of nItems) {
      const ctx = getNeighborContext(newParas, ni.pos, ni.pos);
      results.push({
        kind: "added",
        confidence: "high",
        needsReview: false,
        chapterTitle,
        sceneIndex,
        oldParagraphIndices: [],
        newParagraphIndices: [ni.p.index],
        originalText: "",
        revisedText: ni.p.text,
        contextBefore: ctx.before,
        contextAfter: ctx.after,
        similarity: 0,
        note: "新增段落",
      });
    }
    return results;
  }

  if (nItems.length === 0) {
    for (const oi of oItems) {
      const ctx = getNeighborContext(oldParas, oi.pos, oi.pos);
      results.push({
        kind: "deleted",
        confidence: "high",
        needsReview: false,
        chapterTitle,
        sceneIndex,
        oldParagraphIndices: [oi.p.index],
        newParagraphIndices: [],
        originalText: oi.p.text,
        revisedText: "",
        contextBefore: ctx.before,
        contextAfter: ctx.after,
        similarity: 0,
        note: "删除段落",
      });
    }
    return results;
  }

  // Case 1: 1:1 edit
  if (oItems.length === 1 && nItems.length === 1) {
    const o = oItems[0]!;
    const n = nItems[0]!;
    results.push(buildSinglePairItem(oldParas, o, n, chapterTitle, sceneIndex));
    return results;
  }

  // Case 2: 1:N split check
  if (oItems.length === 1 && nItems.length >= 2) {
    const o = oItems[0]!;
    const combined = nItems.map((x) => x.p.text).join("\n");
    const sim = textSimilarity(o.p.text, combined);
    const ctx = getNeighborContext(oldParas, o.pos, o.pos);
    results.push({
      kind: sim >= 0.35 ? "one_to_many_split" : "large_rewrite",
      confidence: sim >= 0.55 ? "high" : sim >= 0.35 ? "medium" : "low",
      needsReview: sim < 0.35,
      chapterTitle,
      sceneIndex,
      oldParagraphIndices: [o.p.index],
      newParagraphIndices: nItems.map((x) => x.p.index),
      originalText: o.p.text,
      revisedText: combined,
      contextBefore: ctx.before,
      contextAfter: ctx.after,
      similarity: sim,
      note: sim >= 0.35 ? `段落拆分（1 → ${nItems.length}）` : "大段重写，需人工核对",
    });
    return results;
  }

  // Case 3: N:1 merge check
  if (oItems.length >= 2 && nItems.length === 1) {
    const n = nItems[0]!;
    const combined = oItems.map((x) => x.p.text).join("\n");
    const sim = textSimilarity(combined, n.p.text);
    const ctx = getNeighborContext(oldParas, oItems[0]!.pos, oItems[oItems.length - 1]!.pos);
    results.push({
      kind: sim >= 0.35 ? "many_to_one_merge" : "large_rewrite",
      confidence: sim >= 0.55 ? "high" : sim >= 0.35 ? "medium" : "low",
      needsReview: sim < 0.35,
      chapterTitle,
      sceneIndex,
      oldParagraphIndices: oItems.map((x) => x.p.index),
      newParagraphIndices: [n.p.index],
      originalText: combined,
      revisedText: n.p.text,
      contextBefore: ctx.before,
      contextAfter: ctx.after,
      similarity: sim,
      note: sim >= 0.35 ? `段落合并（${oItems.length} → 1）` : "大段重写，需人工核对",
    });
    return results;
  }

  // Case 4: General M:N gap — try greedy similarity pairing first, emit splits/merges or large_rewrite
  const matchedOld = new Set<number>();
  const matchedNew = new Set<number>();
  const candidates: Array<{ oi: number; ni: number; sim: number }> = [];
  for (let i = 0; i < oItems.length; i += 1) {
    for (let j = 0; j < nItems.length; j += 1) {
      const sim = textSimilarity(oItems[i]!.p.text, nItems[j]!.p.text);
      if (sim >= 0.4) {
        candidates.push({ oi: i, ni: j, sim });
      }
    }
  }
  candidates.sort((a, b) => b.sim - a.sim);

  for (const c of candidates) {
    if (matchedOld.has(c.oi) || matchedNew.has(c.ni)) continue;
    matchedOld.add(c.oi);
    matchedNew.add(c.ni);
    results.push(buildSinglePairItem(oldParas, oItems[c.oi]!, nItems[c.ni]!, chapterTitle, sceneIndex));
  }

  const remOld = oItems.filter((_x, i) => !matchedOld.has(i));
  const remNew = nItems.filter((_x, j) => !matchedNew.has(j));
  if (remOld.length > 0 && remNew.length > 0) {
    const oldText = remOld.map((x) => x.p.text).join("\n");
    const newText = remNew.map((x) => x.p.text).join("\n");
    const sim = textSimilarity(oldText, newText);
    const ctx = getNeighborContext(oldParas, remOld[0]!.pos, remOld[remOld.length - 1]!.pos);
    let kind: AlignmentKind = "large_rewrite";
    if (remOld.length === 1 && remNew.length > 1 && sim >= 0.35) kind = "one_to_many_split";
    else if (remOld.length > 1 && remNew.length === 1 && sim >= 0.35) kind = "many_to_one_merge";

    results.push({
      kind,
      confidence: kind === "large_rewrite" ? "low" : sim >= 0.5 ? "high" : "medium",
      needsReview: kind === "large_rewrite",
      chapterTitle,
      sceneIndex,
      oldParagraphIndices: remOld.map((x) => x.p.index),
      newParagraphIndices: remNew.map((x) => x.p.index),
      originalText: oldText,
      revisedText: newText,
      contextBefore: ctx.before,
      contextAfter: ctx.after,
      similarity: sim,
      note: kind === "large_rewrite" ? `多段大改写（${remOld.length} ↔ ${remNew.length}），低可信度待核对` : `多段结构调整（${remOld.length} → ${remNew.length}）`,
    });
  } else if (remOld.length > 0) {
    for (const oi of remOld) {
      const ctx = getNeighborContext(oldParas, oi.pos, oi.pos);
      results.push({
        kind: "deleted",
        confidence: "medium",
        needsReview: false,
        chapterTitle,
        sceneIndex,
        oldParagraphIndices: [oi.p.index],
        newParagraphIndices: [],
        originalText: oi.p.text,
        revisedText: "",
        contextBefore: ctx.before,
        contextAfter: ctx.after,
        similarity: 0,
        note: "删除段落",
      });
    }
  } else if (remNew.length > 0) {
    for (const ni of remNew) {
      const ctx = getNeighborContext(newParas, ni.pos, ni.pos);
      results.push({
        kind: "added",
        confidence: "medium",
        needsReview: false,
        chapterTitle,
        sceneIndex,
        oldParagraphIndices: [],
        newParagraphIndices: [ni.p.index],
        originalText: "",
        revisedText: ni.p.text,
        contextBefore: ctx.before,
        contextAfter: ctx.after,
        similarity: 0,
        note: "新增段落",
      });
    }
  }

  return results;
}

function buildSinglePairItem(
  oldParas: TextParagraph[],
  o: { p: TextParagraph; pos: number },
  n: { p: TextParagraph; pos: number },
  chapterTitle: string,
  sceneIndex: number
): AlignedChangeItem {
  const ctx = getNeighborContext(oldParas, o.pos, o.pos);
  if (stripFormattingAndPunctuation(o.p.text) === stripFormattingAndPunctuation(n.p.text)) {
    return {
      kind: "formatting_only",
      confidence: "high",
      needsReview: false,
      chapterTitle,
      sceneIndex,
      oldParagraphIndices: [o.p.index],
      newParagraphIndices: [n.p.index],
      originalText: o.p.text,
      revisedText: n.p.text,
      contextBefore: ctx.before,
      contextAfter: ctx.after,
      similarity: 1,
      note: "仅标点或格式变化",
    };
  }
  const sim = textSimilarity(o.p.text, n.p.text);
  const isLargeRewrite = sim < 0.25;
  return {
    kind: isLargeRewrite ? "large_rewrite" : "one_to_one",
    confidence: isLargeRewrite ? "low" : sim >= 0.45 ? "high" : "medium",
    needsReview: isLargeRewrite,
    chapterTitle,
    sceneIndex,
    oldParagraphIndices: [o.p.index],
    newParagraphIndices: [n.p.index],
    originalText: o.p.text,
    revisedText: n.p.text,
    contextBefore: ctx.before,
    contextAfter: ctx.after,
    similarity: sim,
    note: isLargeRewrite ? `整段重写（相似度 ${(sim * 100).toFixed(0)}%），低可信度待核对` : `段落一对一修订（相似度 ${(sim * 100).toFixed(0)}%）`,
  };
}

/**
 * Multi-level document alignment: work -> chapter -> scene/block -> paragraph -> sentence/char diff.
 */
export function alignDocuments(oldText: string, newText: string, fallbackChapterTitle = ""): AlignedChangeItem[] {
  const oldBlocks = segmentIntoBlocks(oldText);
  const newBlocks = segmentIntoBlocks(newText);

  // Flatten paragraphs while retaining chapter/scene metadata when scene count differs cleanly
  const oldParas = oldBlocks.flatMap((b) => b.paragraphs);
  const newParas = newBlocks.flatMap((b) => b.paragraphs);
  const chapterTitle =
    newBlocks.find((b) => b.chapterTitle)?.chapterTitle ||
    oldBlocks.find((b) => b.chapterTitle)?.chapterTitle ||
    fallbackChapterTitle;

  const { anchors, movedPairs } = findExactAnchors(oldParas, newParas);
  const movedOldSet = new Set(movedPairs.map((m) => m.oldPos));
  const movedNewSet = new Set(movedPairs.map((m) => m.newPos));

  const changes: AlignedChangeItem[] = [];

  // Record moved paragraphs explicitly (never misclassified as delete + add)
  for (const m of movedPairs) {
    const op = oldParas[m.oldPos]!;
    const np = newParas[m.newPos]!;
    const ctx = getNeighborContext(newParas, m.newPos, m.newPos);
    changes.push({
      kind: "moved",
      confidence: "high",
      needsReview: false,
      chapterTitle,
      sceneIndex: 0,
      oldParagraphIndices: [op.index],
      newParagraphIndices: [np.index],
      originalText: op.text,
      revisedText: np.text,
      contextBefore: ctx.before,
      contextAfter: ctx.after,
      similarity: 1,
      note: `段落位置移动（第 ${op.index + 1} 段 → 第 ${np.index + 1} 段）`,
    });
  }

  let prevOld = 0;
  let prevNew = 0;
  const sentinelAnchors: AnchorPair[] = [...anchors, { oldPos: oldParas.length, newPos: newParas.length }];

  for (const anchor of sentinelAnchors) {
    const oldSlice = oldParas.slice(prevOld, anchor.oldPos);
    const newSlice = newParas.slice(prevNew, anchor.newPos);
    if (oldSlice.length > 0 || newSlice.length > 0) {
      changes.push(
        ...alignGap(
          oldParas,
          newParas,
          oldSlice,
          newSlice,
          prevOld,
          prevNew,
          chapterTitle,
          0,
          movedOldSet,
          movedNewSet
        )
      );
    }
    prevOld = anchor.oldPos + 1;
    prevNew = anchor.newPos + 1;
  }

  return changes;
}
