import { createHash, randomUUID } from "node:crypto";
import type { LengthRelation } from "../shared/types.ts";

export function nowIso(input?: string | number): string {
  if (typeof input === "number" && Number.isFinite(input)) {
    return new Date(input).toISOString();
  }
  if (typeof input === "string" && input.trim()) {
    const parsed = Date.parse(input);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return new Date().toISOString();
}

export function normalizeDateUpperBound(input: string): string {
  const trimmed = input.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `${trimmed}T23:59:59.999Z`;
  }
  return trimmed;
}

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function deterministicId(prefix: string, parts: ReadonlyArray<string | number | null | undefined>): string {
  const payload = parts.map((p) => (p === null || p === undefined ? "" : String(p))).join("\u001f");
  return `${prefix}_${sha256(payload).slice(0, 24)}`;
}

export function newId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
}

export function normalizeNewlines(text: string): string {
  return text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

export function normalizeForFingerprint(text: string): string {
  return normalizeNewlines(text)
    .replace(/[\s\u3000]+/g, "")
    .replace(/[“”"'‘’`]/g, "")
    .toLowerCase();
}

export function stripFormattingAndPunctuation(text: string): string {
  return normalizeNewlines(text)
    .replace(/[\s\u3000*_#`~>|\-]+/g, "")
    .replace(/[，。！？、；：（）()【】\[\]「」『』《》〈〉—–…·,.!?;:'"“”‘’]/g, "");
}

export function lengthRelation(beforeText: string, afterText: string): { delta: number; relation: LengthRelation } {
  const delta = Array.from(afterText).length - Array.from(beforeText).length;
  if (delta > 0) return { delta, relation: "longer" };
  if (delta < 0) return { delta, relation: "shorter" };
  return { delta: 0, relation: "equal" };
}

export function charLength(text: string): number {
  return Array.from(text).length;
}

export function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function clampContext(text: string, start: number, end: number, radius = 160): { before: string; after: string } {
  const s = Math.max(0, Math.min(text.length, start));
  const e = Math.max(s, Math.min(text.length, end));
  return {
    before: text.slice(Math.max(0, s - radius), s),
    after: text.slice(e, Math.min(text.length, e + radius)),
  };
}

export interface TextParagraph {
  index: number;
  text: string;
  start: number;
  end: number;
  fingerprint: string;
  isHeading: boolean;
  isSceneBreak: boolean;
}

const SCENE_BREAK_RE = /^(?:[*＊]{3,}|[-—–]{3,}|[=]{3,}|[◇◆○●·•]{2,}|\s*)$/;
const HEADING_RE = /^(?:#{1,6}\s+.+|第[零一二三四五六七八九十百千万0-9]+[章回节卷幕集].*|chapter\s+\d+.*)$/i;

export function splitParagraphs(rawText: string): TextParagraph[] {
  const text = normalizeNewlines(rawText);
  const lines = text.split("\n");
  const result: TextParagraph[] = [];
  let offset = 0;
  let index = 0;
  for (const line of lines) {
    const start = offset;
    const end = start + line.length;
    offset = end + 1;
    const trimmed = line.trim();
    if (!trimmed) continue;
    const isSceneBreak = SCENE_BREAK_RE.test(trimmed) && !HEADING_RE.test(trimmed);
    const isHeading = HEADING_RE.test(trimmed);
    result.push({
      index,
      text: trimmed,
      start,
      end,
      fingerprint: sha256(normalizeForFingerprint(trimmed)).slice(0, 20),
      isHeading,
      isSceneBreak,
    });
    index += 1;
  }
  return result;
}

export function splitSentences(text: string): string[] {
  const normalized = normalizeNewlines(text).trim();
  if (!normalized) return [];
  const parts: string[] = [];
  let buf = "";
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]!;
    buf += ch;
    if ("。！？!?；;".includes(ch)) {
      let j = i + 1;
      while (j < normalized.length && "”’」』\"')）".includes(normalized[j]!)) {
        buf += normalized[j]!;
        j += 1;
      }
      i = j - 1;
      if (buf.trim()) parts.push(buf.trim());
      buf = "";
    }
  }
  if (buf.trim()) parts.push(buf.trim());
  return parts;
}

export function bigramSet(text: string): Set<string> {
  const clean = normalizeForFingerprint(text);
  const out = new Set<string>();
  if (!clean) return out;
  if (clean.length === 1) {
    out.add(clean);
    return out;
  }
  for (let i = 0; i < clean.length - 1; i += 1) {
    out.add(clean.slice(i, i + 2));
  }
  return out;
}

export function textSimilarity(a: string, b: string): number {
  const na = normalizeForFingerprint(a);
  const nb = normalizeForFingerprint(b);
  if (!na && !nb) return 1;
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const setA = bigramSet(na);
  const setB = bigramSet(nb);
  let overlap = 0;
  for (const g of setA) {
    if (setB.has(g)) overlap += 1;
  }
  return (2 * overlap) / (setA.size + setB.size);
}

export function computeCharDiffRange(before: string, after: string): {
  prefixLen: number;
  oldEnd: number;
  newEnd: number;
  deleted: string;
  inserted: string;
} {
  let prefixLen = 0;
  const minLen = Math.min(before.length, after.length);
  while (prefixLen < minLen && before[prefixLen] === after[prefixLen]) {
    prefixLen += 1;
  }
  let oldEnd = before.length;
  let newEnd = after.length;
  while (oldEnd > prefixLen && newEnd > prefixLen && before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd -= 1;
    newEnd -= 1;
  }
  return {
    prefixLen,
    oldEnd,
    newEnd,
    deleted: before.slice(prefixLen, oldEnd),
    inserted: after.slice(prefixLen, newEnd),
  };
}

export function findAllOccurrences(haystack: string, needle: string): number[] {
  if (!needle) return [];
  const positions: number[] = [];
  let idx = 0;
  while (idx <= haystack.length - needle.length) {
    const found = haystack.indexOf(needle, idx);
    if (found === -1) break;
    positions.push(found);
    idx = found + 1;
  }
  return positions;
}

export function slugifyId(input: string, prefix = "w"): string {
  const trimmed = input.trim();
  if (!trimmed) return `${prefix}_default`;
  const ascii = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (ascii.length >= 2 && /^[a-z0-9]/.test(ascii) && ascii === trimmed.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "")) {
    // Include short hash when non-ASCII characters existed to avoid collisions (e.g. different Chinese titles)
    if (/[^\x00-\x7F]/.test(trimmed)) {
      return `${prefix}_${sha256(trimmed).slice(0, 12)}`;
    }
    return `${prefix}_${ascii.slice(0, 40)}`;
  }
  return `${prefix}_${sha256(trimmed).slice(0, 12)}`;
}

export function decodeXmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&#([0-9]+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

export function csvEscape(value: unknown): string {
  let str = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function rangesOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  if (aStart === aEnd && bStart === bEnd) return aStart === bStart;
  if (aStart === aEnd) return aStart >= bStart && aStart <= bEnd;
  if (bStart === bEnd) return bStart >= aStart && bStart <= aEnd;
  return aStart < bEnd && bStart < aEnd;
}
