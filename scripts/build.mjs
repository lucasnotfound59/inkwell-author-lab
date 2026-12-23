import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "dist");
const PKG_DIR = join(DIST, "package");
const MANIFEST = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8"));
const ZIP_NAME = `inkwell-author-lab-${MANIFEST.version}.zip`;

const IMPORT_RE =
  /(?:^|\n)\s*import\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["'];?/g;
const EXPORT_FROM_RE =
  /(?:^|\n)\s*export\s+(?:type\s+)?\{[\s\S]*?\}\s+from\s+["']([^"']+)["'];?/g;

function extractRelativeDeps(source) {
  const deps = [];
  const clean = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  for (const re of [IMPORT_RE, EXPORT_FROM_RE]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(clean)) !== null) {
      const spec = m[1];
      if (spec.startsWith(".")) deps.push(spec);
    }
  }
  return deps;
}

function collectOrderedModules(entryFile) {
  const visited = new Set();
  const visiting = new Set();
  const order = [];

  function visit(file) {
    const abs = resolve(file);
    if (visited.has(abs)) return;
    if (visiting.has(abs)) {
      throw new Error(`Circular dependency detected involving ${relative(ROOT, abs)}`);
    }
    visiting.add(abs);
    const raw = readFileSync(abs, "utf8");
    const deps = extractRelativeDeps(raw);
    for (const dep of deps) {
      visit(resolve(dirname(abs), dep));
    }
    visiting.delete(abs);
    visited.add(abs);
    order.push(abs);
  }

  visit(entryFile);
  return order;
}

function extractNodeImports(jsCode) {
  const map = new Map(); // module -> { named: Set<string>, defaultName?: string }
  const re = /(?:^|\n)\s*import\s+([\s\S]*?)\s+from\s+["'](node:[^"']+)["'];?/g;
  let m;
  while ((m = re.exec(jsCode)) !== null) {
    const clause = m[1].trim();
    const mod = m[2];
    if (!clause) continue;
    let entry = map.get(mod);
    if (!entry) {
      entry = { named: new Set() };
      map.set(mod, entry);
    }
    const namedMatch = clause.match(/\{([\s\S]*?)\}/);
    if (namedMatch) {
      for (const part of namedMatch[1].split(",")) {
        const clean = part.trim().replace(/^type\s+/, "");
        if (clean) entry.named.add(clean);
      }
    } else if (!clause.startsWith("*")) {
      entry.defaultName = clause;
    }
  }
  return map;
}

function stripModuleSyntax(jsCode, keepExportNames = new Set()) {
  let out = jsCode;
  // Remove all import statements (node:* are hoisted separately for worker)
  out = out.replace(/(?:^|\n)\s*import\s+[\s\S]*?\s+from\s+["'][^"']+["'];?/g, "\n");
  out = out.replace(/(?:^|\n)\s*import\s+["'][^"']+["'];?/g, "\n");
  // Remove re-exports
  out = out.replace(/(?:^|\n)\s*export\s+\{[\s\S]*?\}\s+from\s+["'][^"']+["'];?/g, "\n");
  out = out.replace(/(?:^|\n)\s*export\s+\{[\s\S]*?\};?/g, "\n");
  // Strip `export ` on declarations except preserved entry exports
  out = out.replace(
    /^(\s*)export\s+(async\s+)?(function|class|const|let|var)\s+([A-Za-z0-9_$]+)/gm,
    (_full, indent, asyncKw, kw, name) => {
      if (keepExportNames.has(name)) {
        return `${indent}export ${asyncKw ?? ""}${kw} ${name}`;
      }
      return `${indent}${asyncKw ?? ""}${kw} ${name}`;
    }
  );
  return out;
}

function transpileTsFile(filePath) {
  const ts = readFileSync(filePath, "utf8");
  return stripTypeScriptTypes(ts, { mode: "strip" });
}

function buildWorkerBundle() {
  const entry = join(ROOT, "server", "index.ts");
  const modules = collectOrderedModules(entry);
  const nodeImports = new Map();
  const chunks = [];

  for (const modPath of modules) {
    const isEntry = modPath === resolve(entry);
    const js = transpileTsFile(modPath);
    const modNodeImports = extractNodeImports(js);
    for (const [spec, info] of modNodeImports.entries()) {
      let dest = nodeImports.get(spec);
      if (!dest) {
        dest = { named: new Set(), defaultName: undefined };
        nodeImports.set(spec, dest);
      }
      for (const n of info.named) dest.named.add(n);
      if (info.defaultName) dest.defaultName = info.defaultName;
    }
    const stripped = stripModuleSyntax(js, isEntry ? new Set(["activate", "deactivate"]) : new Set());
    chunks.push(`// --- ${relative(ROOT, modPath)} ---\n${stripped.trim()}`);
  }

  const headerLines = ["// Built by scripts/build.mjs — zero external dependencies (Node 24 built-ins only)."];
  for (const [spec, info] of [...nodeImports.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const named = [...info.named].sort();
    if (info.defaultName && named.length > 0) {
      headerLines.push(`import ${info.defaultName}, { ${named.join(", ")} } from "${spec}";`);
    } else if (info.defaultName) {
      headerLines.push(`import ${info.defaultName} from "${spec}";`);
    } else if (named.length > 0) {
      headerLines.push(`import { ${named.join(", ")} } from "${spec}";`);
    }
  }

  const finalCode = `${headerLines.join("\n")}\n\n${chunks.join("\n\n")}\n`;
  writeFileSync(join(PKG_DIR, "worker.mjs"), finalCode, "utf8");
}

function buildUiBundle() {
  const srcDir = join(ROOT, "src");
  const outUiDir = join(PKG_DIR, "ui");
  mkdirSync(outUiDir, { recursive: true });

  const htmlSrc = join(srcDir, "index.html");
  const cssSrc = join(srcDir, "styles.css");
  const appEntry = join(srcDir, "app.ts");

  if (!existsSync(htmlSrc) || !existsSync(appEntry)) {
    throw new Error("Missing UI entry files (src/index.html or src/app.ts).");
  }

  cpSync(htmlSrc, join(outUiDir, "index.html"));
  if (existsSync(cssSrc)) {
    cpSync(cssSrc, join(outUiDir, "styles.css"));
  } else {
    writeFileSync(join(outUiDir, "styles.css"), "", "utf8");
  }

  const modules = collectOrderedModules(appEntry);
  const chunks = [];
  for (const modPath of modules) {
    const js = transpileTsFile(modPath);
    const stripped = stripModuleSyntax(js, new Set());
    chunks.push(`// --- ${relative(ROOT, modPath)} ---\n${stripped.trim()}`);
  }

  const wrapped = `// Built by scripts/build.mjs — standalone UI bundle.\n(function () {\n"use strict";\n\n${chunks.join("\n\n")}\n\n})();\n`;
  writeFileSync(join(outUiDir, "app.js"), wrapped, "utf8");
}

// Pure-Node CRC32 & ZIP writer (DEFLATE level 6, POSIX forward-slash paths, zero symlinks)
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function walkFiles(dir, base = dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...walkFiles(full, base));
    } else if (st.isFile()) {
      out.push({ full, rel: relative(base, full).replace(/\\/g, "/") });
    }
  }
  return out;
}

function createZipBuffer(sourceDir) {
  const files = walkFiles(sourceDir);
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.rel, "utf8");
    const raw = readFileSync(file.full);
    const compressed = deflateRawSync(raw, { level: 6 });
    const useDeflate = compressed.length < raw.length;
    const payload = useDeflate ? compressed : raw;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(raw);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0x5421, 12); // deterministic DOS date
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x5421, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralSize = centralParts.reduce((acc, b) => acc + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function main() {
  rmSync(DIST, { recursive: true, force: true });
  mkdirSync(PKG_DIR, { recursive: true });

  cpSync(join(ROOT, "manifest.json"), join(PKG_DIR, "manifest.json"));
  buildWorkerBundle();
  buildUiBundle();

  const zipBuf = createZipBuffer(PKG_DIR);
  const zipPath = join(DIST, ZIP_NAME);
  writeFileSync(zipPath, zipBuf);

  const sha = createHash("sha256").update(zipBuf).digest("hex");
  writeFileSync(join(DIST, "SHA256SUMS"), `${sha}  ${ZIP_NAME}\n`, "utf8");

  process.stdout.write(
    `Built ${ZIP_NAME} (${zipBuf.length} bytes, sha256=${sha.slice(0, 16)}...)\n`
  );
}

main();
