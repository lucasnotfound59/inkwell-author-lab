import { inflateRawSync } from "node:zlib";
import type {
  ImportBatchView,
  ImportFileInput,
  ImportStagingItem,
  ImportSuggestionItem,
  PluginContext,
  VersionSourceType,
} from "../shared/types.ts";
import { alignDocuments } from "./alignment.ts";
import { classifyChange, resolveHistoricalAutoPreference } from "./classifier.ts";
import type { AuthorLabDb } from "./db.ts";
import { computeLineageGroupId, computePairFingerprint, runDeduplication } from "./dedup.ts";
import {
  decodeXmlEntities,
  deterministicId,
  lengthRelation,
  newId,
  normalizeNewlines,
  nowIso,
  safeJsonParse,
  sha256,
  slugifyId,
} from "./utils.ts";

const MAX_ZIP_ENTRIES = 500;
const MAX_ENTRY_BYTES = 16 * 1024 * 1024;
const MAX_TOTAL_BYTES = 32 * 1024 * 1024;

interface ZipEntry {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function readZipEntryBytes(zipBuffer: Buffer, targetName: string): Buffer {
  // Locate End of Central Directory (EOCD)
  const minEocd = 22;
  const maxSearch = Math.min(zipBuffer.length, 65557);
  let eocdOffset = -1;
  for (let i = zipBuffer.length - minEocd; i >= zipBuffer.length - maxSearch; i -= 1) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("无效的 DOCX/ZIP 文件：未找到中央目录");
  }

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new Error(`DOCX 条目数量超过限制（${totalEntries} > ${MAX_ZIP_ENTRIES}）`);
  }
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);
  let pos = cdOffset;
  let totalUncompressed = 0;
  let found: ZipEntry | null = null;

  for (let i = 0; i < totalEntries; i += 1) {
    if (pos + 46 > zipBuffer.length || zipBuffer.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error("无效的 DOCX/ZIP 中央目录记录");
    }
    const compressionMethod = zipBuffer.readUInt16LE(pos + 10);
    const compressedSize = zipBuffer.readUInt32LE(pos + 20);
    const uncompressedSize = zipBuffer.readUInt32LE(pos + 24);
    const nameLen = zipBuffer.readUInt16LE(pos + 28);
    const extraLen = zipBuffer.readUInt16LE(pos + 30);
    const commentLen = zipBuffer.readUInt16LE(pos + 32);
    const localHeaderOffset = zipBuffer.readUInt32LE(pos + 42);
    const name = zipBuffer.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");

    if (name.includes("..") || name.startsWith("/") || name.includes("\\")) {
      throw new Error("DOCX 包含不安全路径，已拒绝读取");
    }
    if (uncompressedSize > MAX_ENTRY_BYTES) {
      throw new Error("DOCX 单个文件体积超过安全限制（16MB）");
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_TOTAL_BYTES) {
      throw new Error("DOCX 总解压体积超过安全限制（32MB）");
    }

    if (name === targetName) {
      found = { name, compressionMethod, compressedSize, uncompressedSize, localHeaderOffset };
    }
    pos += 46 + nameLen + extraLen + commentLen;
  }

  if (!found) {
    throw new Error(`DOCX 缺少必需文件：${targetName}`);
  }

  const lh = found.localHeaderOffset;
  if (lh + 30 > zipBuffer.length || zipBuffer.readUInt32LE(lh) !== 0x04034b50) {
    throw new Error("无效的 DOCX 本地文件头");
  }
  const lhNameLen = zipBuffer.readUInt16LE(lh + 26);
  const lhExtraLen = zipBuffer.readUInt16LE(lh + 28);
  const dataStart = lh + 30 + lhNameLen + lhExtraLen;
  const compressed = zipBuffer.subarray(dataStart, dataStart + found.compressedSize);

  let data: Buffer;
  if (found.compressionMethod === 0) {
    data = Buffer.from(compressed);
  } else if (found.compressionMethod === 8) {
    data = inflateRawSync(compressed, { maxOutputLength: MAX_ENTRY_BYTES });
  } else {
    throw new Error(`不支持的 DOCX 压缩方式：${found.compressionMethod}`);
  }
  if (data.length > MAX_ENTRY_BYTES) {
    throw new Error("DOCX 解压后体积超过安全限制");
  }
  return data;
}

export function extractTextFromDocxBuffer(buffer: Buffer): string {
  const xmlBytes = readZipEntryBytes(buffer, "word/document.xml");
  const xml = xmlBytes.toString("utf8");

  // Reject XXE / DTD declarations outright
  if (/<!DOCTYPE/i.test(xml) || /<!ENTITY/i.test(xml)) {
    throw new Error("DOCX XML 包含禁止的 DTD/ENTITY 声明，已拒绝导入");
  }

  // Extract paragraph text cleanly without executing any XML processing
  const withBreaks = xml
    .replace(/<w:tab(?:\s[^>]*)?\/>/g, "\t")
    .replace(/<w:br(?:\s[^>]*)?\/>/g, "\n")
    .replace(/<\/w:p>/g, "\n\n");

  // Collect text inside <w:t ...>...</w:t> and preserved newlines
  const out: string[] = [];
  const tokenRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|\n\n|\n|\t/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(withBreaks)) !== null) {
    if (match[1] !== undefined) {
      out.push(decodeXmlEntities(match[1]));
    } else {
      out.push(match[0]);
    }
  }
  const normalized = normalizeNewlines(out.join(""))
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return normalized;
}

export function extractFileText(file: Pick<ImportFileInput, "name" | "encoding" | "content">): {
  format: "docx" | "md" | "txt";
  text: string;
} {
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".docx")) {
    const buf =
      file.encoding === "base64" ? Buffer.from(file.content, "base64") : Buffer.from(file.content, "utf8");
    return { format: "docx", text: extractTextFromDocxBuffer(buf) };
  }
  const raw =
    file.encoding === "base64" ? Buffer.from(file.content, "base64").toString("utf8") : file.content;
  const format = lower.endsWith(".md") || lower.endsWith(".markdown") ? "md" : "txt";
  return { format, text: normalizeNewlines(raw).trim() };
}

const VERSION_KEYWORDS: Array<{ re: RegExp; order: number; label: string }> = [
  { re: /(?:初稿|一稿|draft[\s_-]*1|v1(?:\.0)?)/i, order: 1, label: "初稿" },
  { re: /(?:二稿|修改稿1|draft[\s_-]*2|v2(?:\.0)?)/i, order: 2, label: "二稿" },
  { re: /(?:三稿|修订稿|draft[\s_-]*3|v3(?:\.0)?)/i, order: 3, label: "三稿" },
  { re: /(?:四稿|draft[\s_-]*4|v4(?:\.0)?)/i, order: 4, label: "四稿" },
  { re: /(?:定稿|终稿|final)/i, order: 9, label: "终稿" },
];

export function suggestVersionMeta(fileName: string, fallbackIndex: number): {
  stem: string;
  chapterTitle: string;
  versionLabel: string;
  versionOrder: number;
} {
  const base = fileName.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "").trim();
  let versionLabel = `版本 ${fallbackIndex + 1}`;
  let versionOrder = fallbackIndex + 1;
  let stem = base;

  const explicitV = base.match(/[\s_-]*(v\d+(?:\.\d+)?)$/i);
  if (explicitV) {
    versionLabel = explicitV[1]!.toLowerCase();
    versionOrder = Math.max(1, Number.parseInt(versionLabel.slice(1), 10) || fallbackIndex + 1);
    stem = base.slice(0, explicitV.index).trim();
  } else {
    for (const kw of VERSION_KEYWORDS) {
      const m = base.match(kw.re);
      if (m) {
        versionLabel = m[0];
        versionOrder = kw.order;
        stem = base.replace(kw.re, "").replace(/[\s_-]+$/g, "").trim();
        break;
      }
    }
  }

  const dateSuffix = stem.match(/[\s_-]*(\d{8}|\d{4}-\d{2}-\d{2})$/);
  if (dateSuffix) {
    if (versionLabel === `版本 ${fallbackIndex + 1}`) {
      versionLabel = dateSuffix[1]!;
    }
    stem = stem.slice(0, dateSuffix.index).trim();
  }

  const chapterTitle = stem || base || "未命名章节";
  return { stem: chapterTitle, chapterTitle, versionLabel, versionOrder };
}

function mapBatchRow(row: Record<string, unknown>): ImportBatchView {
  return {
    id: String(row.id),
    batchType: row.batch_type === "inkwell" ? "inkwell" : "files",
    workId: String(row.work_id),
    workName: String(row.work_name),
    status: String(row.status) as ImportBatchView["status"],
    totalItems: Number(row.total_items ?? 0),
    processedItems: Number(row.processed_items ?? 0),
    skippedItems: Number(row.skipped_items ?? 0),
    pairsCreated: Number(row.pairs_created ?? 0),
    duplicatesFound: Number(row.duplicates_found ?? 0),
    cursorIndex: Number(row.cursor_index ?? 0),
    errorMessage: String(row.error_message ?? ""),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export class HistoricalImporter {
  private readonly db: AuthorLabDb;

  constructor(db: AuthorLabDb) {
    this.db = db;
  }

  suggestImport(input: {
    files: ImportFileInput[];
    workId?: string;
    workName?: string;
  }): { items: ImportSuggestionItem[]; warnings: string[] } {
    const warnings: string[] = [];
    const items: ImportSuggestionItem[] = [];
    const defaultWorkName = input.workName?.trim() || "未命名作品";
    const defaultWorkId = input.workId?.trim() || slugifyId(defaultWorkName, "w");

    for (let i = 0; i < input.files.length; i += 1) {
      const f = input.files[i]!;
      const itemWarnings: string[] = [];
      let format: "docx" | "md" | "txt" = "txt";
      let text = "";
      try {
        const extracted = extractFileText(f);
        format = extracted.format;
        text = extracted.text;
      } catch (err) {
        itemWarnings.push(err instanceof Error ? err.message : "文件解析失败");
        warnings.push(`${f.name}: ${itemWarnings[0]}`);
      }

      const contentHash = sha256(text || `${f.name}:${f.size}`);
      const meta = suggestVersionMeta(f.name, i);
      const chapterId = slugifyId(`${defaultWorkId}:${meta.chapterTitle}`, "ch");
      const existing = this.db.db
        .prepare("SELECT id FROM source_documents WHERE work_id = ? AND chapter_id = ? AND content_hash = ?")
        .get(defaultWorkId, chapterId, contentHash) as { id: string } | undefined;

      if (existing) {
        itemWarnings.push("数据库已存在相同内容哈希，将跳过重复导入");
      }

      items.push({
        clientId: deterministicId("imp", [f.name, f.size, contentHash]),
        fileName: f.name,
        fileSize: f.size,
        fileFormat: format,
        contentHash,
        workId: defaultWorkId,
        workName: defaultWorkName,
        chapterId,
        chapterTitle: meta.chapterTitle,
        versionLabel: meta.versionLabel,
        versionOrder: meta.versionOrder,
        sourceType: "unknown",
        authorConfirmed: false,
        trainingAllowed: false,
        charCount: Array.from(text).length,
        duplicateInDb: Boolean(existing),
        warnings: itemWarnings,
      });
    }

    // Suggest ascending order within each chapter
    const byChapter = new Map<string, ImportSuggestionItem[]>();
    for (const item of items) {
      const group = byChapter.get(item.chapterId) ?? [];
      group.push(item);
      byChapter.set(item.chapterId, group);
    }
    for (const group of byChapter.values()) {
      group.sort((a, b) => a.versionOrder - b.versionOrder || a.fileName.localeCompare(b.fileName, "zh-CN"));
      let prevOrder = 0;
      for (const item of group) {
        if (item.versionOrder <= prevOrder) {
          item.versionOrder = prevOrder + 1;
        }
        prevOrder = item.versionOrder;
      }
    }

    return { items, warnings };
  }

  startBatch(input: {
    items: ImportStagingItem[];
    workId?: string;
    workName?: string;
    maxItems?: number;
  }): { batch: ImportBatchView; warnings: string[] } {
    const workName = input.workName?.trim() || input.items[0]?.workName || "未命名作品";
    const workId = input.workId?.trim() || input.items[0]?.workId || slugifyId(workName, "w");
    const batchId = newId("bat");
    const at = nowIso();

    const ordered = [...input.items].sort(
      (a, b) =>
        a.chapterId.localeCompare(b.chapterId) ||
        a.versionOrder - b.versionOrder ||
        a.fileName.localeCompare(b.fileName, "zh-CN")
    );

    this.db.db
      .prepare(
        `INSERT INTO import_batches (
          id, batch_type, work_id, work_name, status, total_items,
          processed_items, skipped_items, pairs_created, duplicates_found,
          cursor_index, payload_json, error_message, created_at, updated_at
        ) VALUES (?, 'files', ?, ?, 'pending', ?, 0, 0, 0, 0, 0, ?, '', ?, ?)`
      )
      .run(batchId, workId, workName, ordered.length, JSON.stringify(ordered), at, at);

    return this.processBatch(batchId, input.maxItems);
  }

  resumeBatch(batchId: string, maxItems?: number): { batch: ImportBatchView; warnings: string[] } {
    const row = this.db.db.prepare("SELECT * FROM import_batches WHERE id = ?").get(batchId) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      throw new Error(`未找到导入批次：${batchId}`);
    }
    if (row.status === "completed") {
      return { batch: mapBatchRow(row), warnings: [] };
    }
    return this.processBatch(batchId, maxItems);
  }

  cancelBatch(batchId: string): { batch: ImportBatchView } {
    const row = this.db.db.prepare("SELECT * FROM import_batches WHERE id = ?").get(batchId) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      throw new Error(`未找到导入批次：${batchId}`);
    }
    const at = nowIso();
    this.db.db
      .prepare("UPDATE import_batches SET status = 'cancelled', updated_at = ? WHERE id = ?")
      .run(at, batchId);
    const updated = this.db.db.prepare("SELECT * FROM import_batches WHERE id = ?").get(batchId) as Record<
      string,
      unknown
    >;
    this.db.safeLog("info", "import.cancelled", { batchId });
    return { batch: mapBatchRow(updated) };
  }

  listBatches(workId?: string): ImportBatchView[] {
    const rows = (
      workId
        ? this.db.db
            .prepare("SELECT * FROM import_batches WHERE work_id = ? ORDER BY created_at DESC")
            .all(workId)
        : this.db.db.prepare("SELECT * FROM import_batches ORDER BY created_at DESC").all()
    ) as Array<Record<string, unknown>>;
    return rows.map(mapBatchRow);
  }

  private processBatch(batchId: string, maxItems?: number): { batch: ImportBatchView; warnings: string[] } {
    const warnings: string[] = [];
    const row = this.db.db.prepare("SELECT * FROM import_batches WHERE id = ?").get(batchId) as
      | Record<string, unknown>
      | undefined;
    if (!row) throw new Error(`未找到导入批次：${batchId}`);

    const items = safeJsonParse<ImportStagingItem[]>(String(row.payload_json ?? "[]"), []);
    let cursor = Number(row.cursor_index ?? 0);
    let processed = Number(row.processed_items ?? 0);
    let skipped = Number(row.skipped_items ?? 0);
    let pairsCreated = Number(row.pairs_created ?? 0);
    let duplicatesFound = Number(row.duplicates_found ?? 0);

    const limit = maxItems && maxItems > 0 ? Math.min(items.length, cursor + maxItems) : items.length;
    const startAt = nowIso();
    this.db.db
      .prepare("UPDATE import_batches SET status = 'running', updated_at = ? WHERE id = ?")
      .run(startAt, batchId);

    const touchedWorks = new Set<string>();

    try {
      while (cursor < limit) {
        // Re-check cancellation before each item
        const statusRow = this.db.db
          .prepare("SELECT status FROM import_batches WHERE id = ?")
          .get(batchId) as { status: string } | undefined;
        if (statusRow?.status === "cancelled") {
          break;
        }

        const item = items[cursor]!;
        let extractedText = "";
        let fileFormat: "docx" | "md" | "txt" = item.fileFormat;
        try {
          const parsed = extractFileText({
            name: item.fileName,
            encoding: item.encoding,
            content: item.content,
          });
          extractedText = parsed.text;
          fileFormat = parsed.format;
        } catch (err) {
          warnings.push(`${item.fileName}: ${err instanceof Error ? err.message : "解析失败"}`);
          skipped += 1;
          cursor += 1;
          this.saveBatchCheckpoint(batchId, "running", cursor, processed, skipped, pairsCreated, duplicatesFound, "");
          continue;
        }

        const outcome = this.ingestSingleVersion({
          workId: item.workId,
          workName: item.workName,
          chapterId: item.chapterId,
          chapterTitle: item.chapterTitle,
          sourcePath: item.fileName,
          sourceFormat: fileFormat,
          versionLabel: item.versionLabel,
          versionOrder: item.versionOrder,
          sourceType: item.sourceType,
          authorConfirmed: item.authorConfirmed,
          trainingAllowed: item.trainingAllowed,
          text: extractedText,
          hostRevisionId: null,
        });

        touchedWorks.add(item.workId);
        if (outcome.skipped) {
          skipped += 1;
        } else {
          processed += 1;
          pairsCreated += outcome.pairsCreated;
        }
        cursor += 1;
        this.saveBatchCheckpoint(batchId, "running", cursor, processed, skipped, pairsCreated, duplicatesFound, "");
      }

      for (const wid of touchedWorks) {
        const dedupRes = runDeduplication(this.db, wid);
        duplicatesFound = dedupRes.duplicatesMarked;
      }

      const finalStatusRow = this.db.db
        .prepare("SELECT status FROM import_batches WHERE id = ?")
        .get(batchId) as { status: string } | undefined;
      const nextStatus: ImportBatchView["status"] =
        finalStatusRow?.status === "cancelled"
          ? "cancelled"
          : cursor >= items.length
            ? "completed"
            : "pending";

      this.saveBatchCheckpoint(batchId, nextStatus, cursor, processed, skipped, pairsCreated, duplicatesFound, "");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "导入失败";
      this.saveBatchCheckpoint(batchId, "failed", cursor, processed, skipped, pairsCreated, duplicatesFound, msg);
      warnings.push(msg);
    }

    const finalRow = this.db.db.prepare("SELECT * FROM import_batches WHERE id = ?").get(batchId) as Record<
      string,
      unknown
    >;
    this.db.safeLog("info", "import.batchUpdated", {
      batchId,
      status: String(finalRow.status),
      processed,
      skipped,
      pairsCreated,
    });
    return { batch: mapBatchRow(finalRow), warnings };
  }

  private saveBatchCheckpoint(
    batchId: string,
    status: ImportBatchView["status"],
    cursor: number,
    processed: number,
    skipped: number,
    pairsCreated: number,
    duplicatesFound: number,
    errorMessage: string
  ): void {
    this.db.db
      .prepare(
        `UPDATE import_batches
         SET status = ?, cursor_index = ?, processed_items = ?, skipped_items = ?,
             pairs_created = ?, duplicates_found = ?, error_message = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(status, cursor, processed, skipped, pairsCreated, duplicatesFound, errorMessage, nowIso(), batchId);
  }

  ingestSingleVersion(input: {
    workId: string;
    workName: string;
    chapterId: string;
    chapterTitle: string;
    sourcePath: string;
    sourceFormat: string;
    versionLabel: string;
    versionOrder: number;
    sourceType: VersionSourceType;
    authorConfirmed: boolean;
    trainingAllowed: boolean;
    text: string;
    hostRevisionId: string | null;
  }): { skipped: boolean; versionId: string; pairsCreated: number } {
    const text = normalizeNewlines(input.text).trim();
    const contentHash = sha256(text);
    const charCount = Array.from(text).length;
    const at = nowIso();

    // Idempotency guard: exact same work + chapter + content hash is never duplicated
    const existingDoc = this.db.db
      .prepare("SELECT id FROM source_documents WHERE work_id = ? AND chapter_id = ? AND content_hash = ?")
      .get(input.workId, input.chapterId, contentHash) as { id: string } | undefined;

    if (existingDoc) {
      const existingVer = this.db.db
        .prepare("SELECT id FROM document_versions WHERE document_id = ? ORDER BY version_order ASC LIMIT 1")
        .get(existingDoc.id) as { id: string } | undefined;
      return { skipped: true, versionId: existingVer?.id ?? "", pairsCreated: 0 };
    }

    let pairsCreated = 0;
    let versionId = "";

    this.db.transaction(() => {
      const docId = deterministicId("doc", [input.workId, input.chapterId, contentHash]);
      versionId = deterministicId("ver", [input.workId, input.chapterId, contentHash, input.versionOrder]);

      // Find previous version in same chapter for alignment
      const prevVer = this.db.db
        .prepare(
          `SELECT id, source_type, text_content, version_order
           FROM document_versions
           WHERE work_id = ? AND chapter_id = ?
           ORDER BY version_order DESC, created_at DESC
           LIMIT 1`
        )
        .get(input.workId, input.chapterId) as
        | { id: string; source_type: VersionSourceType; text_content: string; version_order: number }
        | undefined;

      this.db.db
        .prepare(
          `INSERT INTO source_documents (
            id, work_id, work_name, chapter_id, chapter_title, source_path,
            source_format, content_hash, char_count, imported_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          docId,
          input.workId,
          input.workName,
          input.chapterId,
          input.chapterTitle,
          input.sourcePath,
          input.sourceFormat,
          contentHash,
          charCount,
          at
        );

      this.db.db
        .prepare(
          `INSERT INTO document_versions (
            id, document_id, work_id, work_name, chapter_id, chapter_title,
            version_label, version_order, source_type, author_confirmed, training_allowed,
            content_hash, text_content, char_count, parent_version_id, host_revision_id, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          versionId,
          docId,
          input.workId,
          input.workName,
          input.chapterId,
          input.chapterTitle,
          input.versionLabel,
          input.versionOrder,
          input.sourceType,
          input.authorConfirmed ? 1 : 0,
          input.trainingAllowed ? 1 : 0,
          contentHash,
          text,
          charCount,
          prevVer?.id ?? null,
          input.hostRevisionId,
          at
        );

      // Register work metadata entry (never auto-grants live capture or training!)
      const settings = this.db.getSettings();
      if (!settings.works[input.workId]) {
        this.db.setWorkAuth({
          workId: input.workId,
          workName: input.workName,
          allowHistoryImport: false,
          allowLiveCapture: false,
          allowTraining: false,
        });
      }

      if (prevVer) {
        const aligned = alignDocuments(prevVer.text_content, text, input.chapterTitle);
        for (let idx = 0; idx < aligned.length; idx += 1) {
          const item = aligned[idx]!;
          const cls = classifyChange({
            originalText: item.originalText,
            revisedText: item.revisedText,
            alignmentKind: item.kind,
          });
          const pref = resolveHistoricalAutoPreference({
            sourceType: prevVer.source_type,
            targetSourceType: input.sourceType,
            targetAuthorConfirmed: input.authorConfirmed,
            originalText: item.originalText,
            revisedText: item.revisedText,
            alignmentConfidence: item.confidence,
          });
          const lr = lengthRelation(item.originalText, item.revisedText);
          const groupId = computeLineageGroupId(
            input.workId,
            input.chapterId,
            item.originalText || item.revisedText
          );
          const sampleId = deterministicId("smp", [
            input.workId,
            input.chapterId,
            prevVer.id,
            versionId,
            item.kind,
            item.originalText,
            item.revisedText,
            idx,
          ]);
          const fp = computePairFingerprint(input.workId, item.originalText, item.revisedText);
          const reviewStatus = item.needsReview ? "needs_review" : pref.reviewStatus;

          this.db.db
            .prepare(
              `INSERT OR IGNORE INTO preference_pairs (
                sample_id, group_id, work_id, work_name, chapter_id, chapter_title, doc_path,
                trajectory_id, source_version_id, target_version_id, origin_kind, source_type,
                alignment_kind, alignment_confidence, change_type, change_reasons_json, secondary_change_types_json,
                context_before, context_after, original_text, revised_text, final_text,
                chosen_text, rejected_text, preference_label, label_strength,
                author_confirmed, training_allowed, review_status, excluded, exclude_reason,
                superseded, is_duplicate, duplicate_of_sample_id, dedup_fingerprint,
                length_delta, length_relation, provider, model, policy,
                feedback_tags_json, feedback_note, review_note, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 'history', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, 0, '', 0, 0, NULL, ?, ?, ?, NULL, NULL, NULL, '[]', '', ?, ?, ?)`
            )
            .run(
              sampleId,
              groupId,
              input.workId,
              input.workName,
              input.chapterId,
              input.chapterTitle,
              input.sourcePath,
              prevVer.id,
              versionId,
              input.sourceType,
              item.kind,
              item.confidence,
              cls.changeType,
              JSON.stringify(cls.reasons),
              JSON.stringify(cls.secondaryTypes),
              item.contextBefore,
              item.contextAfter,
              item.originalText,
              item.revisedText,
              item.revisedText,
              pref.chosenText,
              pref.rejectedText,
              pref.preferenceLabel,
              pref.labelStrength,
              reviewStatus,
              fp,
              lr.delta,
              lr.relation,
              item.note,
              at,
              at
            );

          pairsCreated += 1;
        }
      }
    });

    return { skipped: false, versionId, pairsCreated };
  }

  async importFromInkwell(
    ctx: PluginContext,
    input: {
      projectId: string;
      projectName?: string;
      paths: string[];
      sourceType?: VersionSourceType;
      authorConfirmed?: boolean;
      trainingAllowed?: boolean;
    }
  ): Promise<{ batch: ImportBatchView; warnings: string[] }> {
    const warnings: string[] = [];
    if (!ctx.permissions.has("documents.read") || !ctx.permissions.has("revisions.read")) {
      throw new Error("缺少 documents.read 或 revisions.read 权限，无法从 Inkwell 导入历史版本");
    }

    const workName = input.projectName?.trim() || input.projectId;
    const workId = input.projectId;
    const batchId = newId("bat");
    const at = nowIso();
    const sourceType: VersionSourceType = input.sourceType ?? "author_revision";

    this.db.db
      .prepare(
        `INSERT INTO import_batches (
          id, batch_type, work_id, work_name, status, total_items,
          processed_items, skipped_items, pairs_created, duplicates_found,
          cursor_index, payload_json, error_message, created_at, updated_at
        ) VALUES (?, 'inkwell', ?, ?, 'running', ?, 0, 0, 0, 0, 0, '[]', '', ?, ?)`
      )
      .run(batchId, workId, workName, input.paths.length, at, at);

    let processed = 0;
    let skipped = 0;
    let pairsCreated = 0;
    let cursor = 0;

    try {
      for (const path of input.paths) {
        const chapterTitle = (path.split("/").pop() || path).replace(/\.[^.]+$/, "");
        const chapterId = slugifyId(`${workId}:${path}`, "ch");
        const snaps = await ctx.revisions.snapshots(workId, path);
        const sortedSnaps = [...snaps].sort((a, b) => {
          const ta = Date.parse(String(a.created ?? a.at ?? 0)) || Number(a.created ?? a.at ?? 0) || 0;
          const tb = Date.parse(String(b.created ?? b.at ?? 0)) || Number(b.created ?? b.at ?? 0) || 0;
          return ta - tb;
        });

        let order = 1;
        for (const snap of sortedSnaps) {
          try {
            const content = await ctx.revisions.snapshotContent(workId, path, snap.id);
            const res = this.ingestSingleVersion({
              workId,
              workName,
              chapterId,
              chapterTitle,
              sourcePath: `${path}#snapshot:${snap.id}`,
              sourceFormat: "inkwell-snapshot",
              versionLabel: snap.reason || `快照 ${order}`,
              versionOrder: order,
              sourceType,
              authorConfirmed: Boolean(input.authorConfirmed),
              trainingAllowed: Boolean(input.trainingAllowed),
              text: content.text,
              hostRevisionId: snap.id,
            });
            order += 1;
            if (res.skipped) skipped += 1;
            else {
              processed += 1;
              pairsCreated += res.pairsCreated;
            }
          } catch (err) {
            warnings.push(`${path} 快照 ${snap.id} 读取失败: ${err instanceof Error ? err.message : "未知错误"}`);
          }
        }

        // Also import latest current doc text as final version
        try {
          const doc = await ctx.documents.read(workId, path);
          const res = this.ingestSingleVersion({
            workId,
            workName,
            chapterId,
            chapterTitle,
            sourcePath: path,
            sourceFormat: "inkwell-current",
            versionLabel: "当前稿",
            versionOrder: order,
            sourceType,
            authorConfirmed: Boolean(input.authorConfirmed),
            trainingAllowed: Boolean(input.trainingAllowed),
            text: doc.text,
            hostRevisionId: null,
          });
          if (res.skipped) skipped += 1;
          else {
            processed += 1;
            pairsCreated += res.pairsCreated;
          }
        } catch (err) {
          warnings.push(`${path} 当前文档读取失败: ${err instanceof Error ? err.message : "未知错误"}`);
        }

        cursor += 1;
        this.saveBatchCheckpoint(batchId, "running", cursor, processed, skipped, pairsCreated, 0, "");
      }

      const dedupRes = runDeduplication(this.db, workId);
      this.saveBatchCheckpoint(
        batchId,
        "completed",
        cursor,
        processed,
        skipped,
        pairsCreated,
        dedupRes.duplicatesMarked,
        ""
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "从 Inkwell 导入失败";
      this.saveBatchCheckpoint(batchId, "failed", cursor, processed, skipped, pairsCreated, 0, msg);
      warnings.push(msg);
    }

    const row = this.db.db.prepare("SELECT * FROM import_batches WHERE id = ?").get(batchId) as Record<
      string,
      unknown
    >;
    return { batch: mapBatchRow(row), warnings };
  }
}
