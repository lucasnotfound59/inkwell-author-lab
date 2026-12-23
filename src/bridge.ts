export type HostTheme = "light" | "dark";

export interface HostContext {
  theme: HostTheme;
  projectId: string | null;
  projectName: string | null;
  pluginId: string | null;
  connected: boolean;
}

export interface HostPickedFile {
  name: string;
  size: number;
  lastModified: number;
  mimeType: string;
  encoding: "base64" | "utf8";
  content: string;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: number;
}

interface PendingFiles {
  resolve: (files: HostPickedFile[]) => void;
  reject: (err: Error) => void;
  timer: number;
}

interface PendingContext {
  resolve: (ctx: { theme: HostTheme; projectId: string | null; projectName: string | null }) => void;
  reject: (err: Error) => void;
  timer: number;
}

type BridgeListener = (ctx: HostContext) => void;

let channel: string | null = null;
let seq = 0;
let initialized = false;
let contextState: HostContext = {
  theme: "light",
  projectId: null,
  projectName: null,
  pluginId: null,
  connected: false,
};

const pendingRpc = new Map<string, PendingRpc>();
const pendingFiles = new Map<string, PendingFiles>();
const pendingContext = new Map<string, PendingContext>();
const initListeners = new Set<BridgeListener>();
const themeListeners = new Set<(theme: HostTheme) => void>();

function nextReqId(prefix: string): string {
  seq += 1;
  return `${prefix}-${Date.now()}-${seq}`;
}

function applyTheme(theme: HostTheme): void {
  document.documentElement.setAttribute("data-theme", theme);
  for (const fn of themeListeners) {
    fn(theme);
  }
}

function postToHost(payload: Record<string, unknown>): void {
  if (!channel || window.parent === window) {
    throw new Error("当前未连接到 Inkwell 宿主，请在 Inkwell 的“作者实验室”面板中打开。");
  }
  window.parent.postMessage({ ...payload, channel }, "*");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function handleMessage(event: MessageEvent): void {
  if (event.source !== window.parent) return;
  const data = event.data;
  if (!isRecord(data) || typeof data.type !== "string") return;

  if (data.type === "inkwell-host:init") {
    if (typeof data.channel !== "string" || !data.channel) return;
    channel = data.channel;
    const theme: HostTheme = data.theme === "dark" ? "dark" : "light";
    contextState = {
      theme,
      projectId: typeof data.projectId === "string" ? data.projectId : null,
      projectName: typeof data.projectName === "string" ? data.projectName : null,
      pluginId: typeof data.pluginId === "string" ? data.pluginId : null,
      connected: true,
    };
    applyTheme(theme);
    for (const fn of initListeners) {
      fn({ ...contextState });
    }
    return;
  }

  if (!channel || data.channel !== channel) return;

  if (data.type === "inkwell-host:theme") {
    const theme: HostTheme = data.theme === "dark" ? "dark" : "light";
    contextState = { ...contextState, theme };
    applyTheme(theme);
    return;
  }

  if (data.type === "inkwell-host:rpc-result") {
    const reqId = typeof data.reqId === "string" ? data.reqId : "";
    const entry = pendingRpc.get(reqId);
    if (!entry) return;
    pendingRpc.delete(reqId);
    window.clearTimeout(entry.timer);
    if (data.ok === true) {
      entry.resolve(data.result);
    } else {
      const msg = typeof data.error === "string" ? data.error : "插件调用失败";
      entry.reject(new Error(msg));
    }
    return;
  }

  if (data.type === "inkwell-host:files-result") {
    const reqId = typeof data.reqId === "string" ? data.reqId : "";
    const entry = pendingFiles.get(reqId);
    if (!entry) return;
    pendingFiles.delete(reqId);
    window.clearTimeout(entry.timer);
    if (data.ok === true && Array.isArray(data.files)) {
      const files: HostPickedFile[] = [];
      for (const item of data.files) {
        if (!isRecord(item)) continue;
        if (
          typeof item.name === "string" &&
          typeof item.content === "string" &&
          (item.encoding === "base64" || item.encoding === "utf8")
        ) {
          files.push({
            name: item.name,
            size: typeof item.size === "number" ? item.size : item.content.length,
            lastModified: typeof item.lastModified === "number" ? item.lastModified : 0,
            mimeType: typeof item.mimeType === "string" ? item.mimeType : "application/octet-stream",
            encoding: item.encoding,
            content: item.content,
          });
        }
      }
      entry.resolve(files);
    } else {
      const msg = typeof data.error === "string" ? data.error : "文件读取失败";
      entry.reject(new Error(msg));
    }
    return;
  }

  if (data.type === "inkwell-host:context-result") {
    const reqId = typeof data.reqId === "string" ? data.reqId : "";
    const entry = pendingContext.get(reqId);
    if (!entry) return;
    pendingContext.delete(reqId);
    window.clearTimeout(entry.timer);
    if (data.ok === true && isRecord(data.context)) {
      const theme: HostTheme = data.context.theme === "dark" ? "dark" : "light";
      const projectId = typeof data.context.projectId === "string" ? data.context.projectId : null;
      const projectName = typeof data.context.projectName === "string" ? data.context.projectName : null;
      contextState = { ...contextState, theme, projectId, projectName };
      applyTheme(theme);
      entry.resolve({ theme, projectId, projectName });
    } else {
      entry.reject(new Error("获取宿主上下文失败"));
    }
  }
}

export function initBridge(onReady: BridgeListener, onTheme?: (theme: HostTheme) => void): void {
  if (!initialized) {
    initialized = true;
    window.addEventListener("message", handleMessage);
  }
  initListeners.add(onReady);
  if (onTheme) {
    themeListeners.add(onTheme);
  }
  if (contextState.connected) {
    onReady({ ...contextState });
  }
}

export function getHostContext(): HostContext {
  return { ...contextState };
}

export function isHostConnected(): boolean {
  return contextState.connected && channel !== null;
}

export function rpc<T>(method: string, params?: unknown, projectId?: string | null): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const reqId = nextReqId("rpc");
    const timer = window.setTimeout(() => {
      pendingRpc.delete(reqId);
      reject(new Error(`请求超时：${method}`));
    }, 30000);
    pendingRpc.set(reqId, {
      resolve: (value) => resolve(value as T),
      reject,
      timer,
    });
    try {
      postToHost({
        type: "plugin.rpc",
        reqId,
        method,
        params,
        projectId: projectId ?? contextState.projectId ?? undefined,
      });
    } catch (err) {
      window.clearTimeout(timer);
      pendingRpc.delete(reqId);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

export function pickFiles(accept?: string, multiple = true): Promise<HostPickedFile[]> {
  return new Promise<HostPickedFile[]>((resolve, reject) => {
    const reqId = nextReqId("files");
    const timer = window.setTimeout(() => {
      pendingFiles.delete(reqId);
      reject(new Error("文件选择超时"));
    }, 120000);
    pendingFiles.set(reqId, { resolve, reject, timer });
    try {
      postToHost({
        type: "host.pickFiles",
        reqId,
        accept: accept ?? ".docx,.md,.markdown,.txt",
        multiple,
      });
    } catch (err) {
      window.clearTimeout(timer);
      pendingFiles.delete(reqId);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

export function downloadFile(filename: string, content: string, mimeType?: string): void {
  postToHost({
    type: "host.downloadFile",
    filename,
    content,
    mimeType: mimeType ?? "text/plain;charset=utf-8",
  });
}

export function notify(message: string): void {
  if (!isHostConnected()) return;
  try {
    postToHost({ type: "host.notify", message });
  } catch {
    // Ignore when disconnected
  }
}

export function fetchContext(): Promise<{ theme: HostTheme; projectId: string | null; projectName: string | null }> {
  return new Promise((resolve, reject) => {
    const reqId = nextReqId("ctx");
    const timer = window.setTimeout(() => {
      pendingContext.delete(reqId);
      reject(new Error("获取宿主上下文超时"));
    }, 10000);
    pendingContext.set(reqId, { resolve, reject, timer });
    try {
      postToHost({ type: "host.getContext", reqId });
    } catch (err) {
      window.clearTimeout(timer);
      pendingContext.delete(reqId);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}
