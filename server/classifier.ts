import type {
  AlignmentKind,
  ChangeType,
  ConfidenceLevel,
  LabelStrength,
  PreferenceLabel,
  VersionSourceType,
} from "../shared/types.ts";
import {
  charLength,
  computeCharDiffRange,
  stripFormattingAndPunctuation,
  textSimilarity,
} from "./utils.ts";

export interface ClassificationResult {
  changeType: ChangeType;
  secondaryTypes: ChangeType[];
  confidence: ConfidenceLevel;
  reasons: string[];
}

export interface AutoPreferenceDecision {
  chosenText: string;
  rejectedText: string;
  preferenceLabel: PreferenceLabel;
  labelStrength: LabelStrength;
  authorConfirmed: boolean;
  trainingAllowed: boolean;
  reviewStatus: "pending" | "needs_review";
}

const TIMELINE_TERMS = /(翌日|次日|三天后|两天后|当晚|翌年|前年|去年|清晨|黄昏|午夜|黎明|正午|钟头|点半|时辰|倒回|先前|此前|多年后|一周前|月初|月底)/;
const WORLDBUILDING_TERMS = /(规定|条例|法典|结界|符文|机关|站规|灯塔|海雾|潮汐钟|电报|邮船|旧例|制度|禁令|族规|信物|暗号|港口|航标|编号)/;
const EMOTION_TERMS = /(害怕|恐惧|紧张|焦虑|悲伤|绝望|愤怒|冷笑|苦笑|发抖|颤抖|哽咽|心沉|窒息|欣喜|松了口气|发慌|难过|委屈|愧疚|寒意|热泪|心跳|胸口|眼眶)/;
const RHETORIC_TERMS = /(仿佛|犹如|宛如|像是|好像|如同一|化作|沉入|吞没|撕开|织成|镀上|凝固|低吟|回荡)/;
const CHAR_TERMS = /(脾气|性子|习惯|一向|向来|眉眼|手指|袖口|步伐|神色|眼神|嘴角|语气|性格|为人|寡言|执拗|冷静|冲动|克制|谨慎)/;
const PLOT_TERMS = /(发现|决定|转身离开|推开门|拿出|交出|藏起|烧掉|寄出|答应|拒绝|赶到|闯入|逃离|失踪|死亡|暴露|真相|线索|证词|钥匙|信封)/;

const FIRST_PERSON = /(?:^|[^a-zA-Z])我(?:们)?/g;
const THIRD_PERSON = /(?:他|她|他们|她们)/g;
const SECOND_PERSON = /你(?:们)?/g;

function countMatches(text: string, regex: RegExp): number {
  const matches = text.match(regex);
  return matches ? matches.length : 0;
}

function hasDialogue(text: string): boolean {
  return /[“”「」『』"]/.test(text) || /(?:说|问|答|低声|开口|嘟囔|喊道|回道)[：:，“「]/.test(text);
}

function sentenceCount(text: string): number {
  const matches = text.match(/[。！？!?；;]/g);
  return matches ? matches.length : text.trim() ? 1 : 0;
}

export function classifyChange(input: {
  originalText: string;
  revisedText: string;
  alignmentKind?: AlignmentKind;
}): ClassificationResult {
  const orig = input.originalText.trim();
  const rev = input.revisedText.trim();
  const reasons: string[] = [];
  const scores = new Map<ChangeType, number>();

  const addScore = (type: ChangeType, weight: number, reason: string) => {
    scores.set(type, (scores.get(type) ?? 0) + weight);
    reasons.push(reason);
  };

  if (
    input.alignmentKind === "formatting_only" ||
    (orig && rev && stripFormattingAndPunctuation(orig) === stripFormattingAndPunctuation(rev))
  ) {
    return {
      changeType: "formatting_change",
      secondaryTypes: [],
      confidence: "high",
      reasons: ["仅涉及标点符号、引号或空白换行调整，正文字符未变化"],
    };
  }

  if (orig && rev) {
    const diff = computeCharDiffRange(orig, rev);
    const delLen = charLength(diff.deleted);
    const insLen = charLength(diff.inserted);
    const sim = textSimilarity(orig, rev);

    // Typo fix: very localized 1-2 char substitution with high overall similarity
    if (delLen >= 1 && delLen <= 2 && insLen >= 1 && insLen <= 2 && sim >= 0.78 && Math.abs(charLength(rev) - charLength(orig)) <= 2) {
      addScore("typo_fix", 5, `局部 ${delLen}->${insLen} 字微调且整体相似度 ${(sim * 100).toFixed(0)}%，符合错别字/用字修正特征`);
    }

    // Narrative POV change
    const pov1Delta = Math.abs(countMatches(rev, FIRST_PERSON) - countMatches(orig, FIRST_PERSON));
    const pov2Delta = Math.abs(countMatches(rev, SECOND_PERSON) - countMatches(orig, SECOND_PERSON));
    const pov3Delta = Math.abs(countMatches(rev, THIRD_PERSON) - countMatches(orig, THIRD_PERSON));
    if ((pov1Delta >= 1 && pov3Delta >= 1) || (pov1Delta >= 2 && pov2Delta >= 1)) {
      addScore("narrative_pov", 6, "人称代词（我/你/他她）出现成对转换，疑似叙事视角调整");
    }

    // Timeline fix
    const origTime = orig.match(TIMELINE_TERMS)?.[0];
    const revTime = rev.match(TIMELINE_TERMS)?.[0];
    if ((origTime || revTime) && origTime !== revTime) {
      addScore("timeline_fix", 5, `时间表达发生变化（${origTime ?? "无"} → ${revTime ?? "无"}）`);
    }

    // Dialogue adjustment
    const isDialogue = hasDialogue(orig) || hasDialogue(rev);
    if (isDialogue) {
      addScore("dialogue_adjustment", 4.5, "修改范围包含引号对白或说话提示语");
    }

    // Pacing adjustment
    const origSents = sentenceCount(orig);
    const revSents = sentenceCount(rev);
    const lenRatio = Math.max(charLength(orig), 1) > 0 ? charLength(rev) / Math.max(charLength(orig), 1) : 1;
    if (
      input.alignmentKind === "one_to_many_split" ||
      input.alignmentKind === "many_to_one_merge" ||
      (Math.abs(revSents - origSents) >= 1 && (lenRatio <= 0.72 || lenRatio >= 1.38))
    ) {
      addScore("pacing_adjustment", 4, `句式切分或篇幅节奏明显变化（句数 ${origSents}→${revSents}，字数比 ${(lenRatio * 100).toFixed(0)}%）`);
    }

    // Rhetoric adjustment
    const origRhet = countMatches(orig, new RegExp(RHETORIC_TERMS.source, "g"));
    const revRhet = countMatches(rev, new RegExp(RHETORIC_TERMS.source, "g"));
    if (origRhet !== revRhet) {
      addScore("rhetoric_adjustment", 3.5, `比喻/修辞意象标记数量变化（${origRhet}→${revRhet}）`);
    }

    // Emotional expression
    const origEmo = countMatches(orig, new RegExp(EMOTION_TERMS.source, "g"));
    const revEmo = countMatches(rev, new RegExp(EMOTION_TERMS.source, "g"));
    if (origEmo !== revEmo) {
      addScore("emotional_expression", 4, `情绪描写关键词变化（${origEmo}→${revEmo}）`);
    }

    // Worldbuilding fix
    const origWorld = countMatches(orig, new RegExp(WORLDBUILDING_TERMS.source, "g"));
    const revWorld = countMatches(rev, new RegExp(WORLDBUILDING_TERMS.source, "g"));
    if (origWorld !== revWorld) {
      addScore("worldbuilding_fix", 4.2, `设定/专有名词相关词变化（${origWorld}→${revWorld}）`);
    }

    // Characterization
    const origChar = countMatches(orig, new RegExp(CHAR_TERMS.source, "g"));
    const revChar = countMatches(rev, new RegExp(CHAR_TERMS.source, "g"));
    if (origChar !== revChar) {
      addScore("characterization", 3.2, `人物特征/动作习惯描写变化（${origChar}→${revChar}）`);
    }

    // Plot change
    const origPlot = countMatches(orig, new RegExp(PLOT_TERMS.source, "g"));
    const revPlot = countMatches(rev, new RegExp(PLOT_TERMS.source, "g"));
    if (origPlot !== revPlot && sim < 0.72) {
      addScore("plot_change", 4.8, `关键行动或事件线索变化（相似度 ${(sim * 100).toFixed(0)}%）`);
    } else if (!isDialogue && sim < 0.35) {
      addScore("plot_change", 4.2, `文本变动较大（相似度 ${(sim * 100).toFixed(0)}%）`);
    } else if (sim < 0.45 && !isDialogue) {
      addScore("plot_change", 3.4, `文本变动较明显（相似度 ${(sim * 100).toFixed(0)}%）`);
    }

    // Fallback style adjustment when text meaningfully changed with moderate similarity
    if (scores.size === 0 && sim >= 0.45 && sim < 0.99) {
      addScore("style_adjustment", 2.5, `语义主干相近（相似度 ${(sim * 100).toFixed(0)}%），归类为文风与措辞调整`);
    }
  } else if (orig || rev) {
    const active = rev || orig;
    if (TIMELINE_TERMS.test(active)) {
      addScore("timeline_fix", 3.5, "新增/删除内容包含时间线索词");
    }
    if (hasDialogue(active)) {
      addScore("dialogue_adjustment", 3.5, "新增/删除内容为对白段落");
    }
    if (PLOT_TERMS.test(active)) {
      addScore("plot_change", 3.8, "新增/删除内容包含情节推进动作");
    }
    if (scores.size === 0) {
      addScore("pacing_adjustment", 2.0, "整段新增或删除，默认影响章节节奏");
    }
  }

  if (scores.size === 0) {
    return {
      changeType: "unknown",
      secondaryTypes: [],
      confidence: "low",
      reasons: ["规则特征不足，建议人工核对分类"],
    };
  }

  const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1]);
  const [topType, topScore] = ranked[0]!;
  const secondaryTypes = ranked.slice(1, 3).map(([t]) => t);
  const confidence: ConfidenceLevel = topScore >= 5 ? "high" : topScore >= 3.2 ? "medium" : "low";

  return {
    changeType: topType,
    secondaryTypes,
    confidence,
    reasons: reasons.slice(0, 4),
  };
}

/**
 * Strict anti-bias preference resolver:
 * - Historical version diffs are ALWAYS implicit and training_allowed = false by default.
 * - Unconfirmed AI outputs (`ai_unconfirmed` or `ai_assisted` without `authorConfirmed`)
 *   NEVER automatically become chosen positive examples.
 */
export function resolveHistoricalAutoPreference(input: {
  sourceType: VersionSourceType;
  targetSourceType: VersionSourceType;
  targetAuthorConfirmed: boolean;
  originalText: string;
  revisedText: string;
  alignmentConfidence: ConfidenceLevel;
}): AutoPreferenceDecision {
  const aiUnconfirmed =
    input.targetSourceType === "ai_unconfirmed" ||
    (input.targetSourceType === "ai_assisted" && !input.targetAuthorConfirmed);

  if (aiUnconfirmed) {
    return {
      chosenText: "",
      rejectedText: "",
      preferenceLabel: "undecided",
      labelStrength: "none",
      authorConfirmed: false,
      trainingAllowed: false,
      reviewStatus: "needs_review",
    };
  }

  if (input.targetSourceType === "other_editor" || input.targetSourceType === "unknown") {
    return {
      chosenText: "",
      rejectedText: "",
      preferenceLabel: "undecided",
      labelStrength: "implicit",
      authorConfirmed: false,
      trainingAllowed: false,
      reviewStatus: "needs_review",
    };
  }

  // Even for author_revision / confirmed ai_assisted, historical diffs remain IMPLICIT
  // and training_allowed = false until the author explicitly reviews/confirms the pair!
  return {
    chosenText: input.revisedText,
    rejectedText: input.originalText,
    preferenceLabel: input.alignmentConfidence === "low" ? "undecided" : "revised_better",
    labelStrength: "implicit",
    authorConfirmed: false,
    trainingAllowed: false,
    reviewStatus: input.alignmentConfidence === "low" ? "needs_review" : "pending",
  };
}

export function isEligibleForDefaultPreferenceExport(row: {
  reviewStatus: string;
  authorConfirmed: boolean;
  trainingAllowed: boolean;
  excluded: boolean;
  isDuplicate: boolean;
  superseded: boolean;
  sourceType: string;
  chosenText: string;
  rejectedText: string;
  preferenceLabel: string;
}): boolean {
  if (row.excluded || row.isDuplicate || row.superseded) return false;
  if (row.reviewStatus !== "confirmed") return false;
  if (!row.authorConfirmed) return false;
  if (!row.trainingAllowed) return false;
  if (row.sourceType === "ai_unconfirmed" && !row.authorConfirmed) return false;
  if (row.preferenceLabel !== "original_better" && row.preferenceLabel !== "revised_better") return false;
  if (!row.chosenText.trim() || !row.rejectedText.trim()) return false;
  if (row.chosenText.trim() === row.rejectedText.trim()) return false;
  return true;
}
