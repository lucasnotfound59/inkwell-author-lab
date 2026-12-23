import {
  CHANGE_TYPE_LABELS,
  LIFECYCLE_STATE_LABELS,
  PREFERENCE_LABEL_LABELS,
  REVIEW_STATUS_LABELS,
  SOURCE_TYPE_LABELS,
  type ChangeType,
  type ConfidenceLevel,
  type ImportBatchStatus,
  type LengthRelation,
  type PreferenceLabel,
  type ReviewStatus,
  type StabilizationBasis,
  type TrajectoryState,
  type VersionSourceType,
} from "../shared/types.ts";

export type DomChild = Node | string | number | null | undefined | false;

export interface DomProps {
  className?: string;
  id?: string;
  title?: string;
  type?: string;
  value?: string | number;
  checked?: boolean;
  disabled?: boolean;
  placeholder?: string;
  min?: string | number;
  max?: string | number;
  rows?: number;
  role?: string;
  tabIndex?: number;
  htmlFor?: string;
  colSpan?: number;
  ariaSelected?: boolean;
  ariaLabel?: string;
  ariaExpanded?: boolean;
  onClick?: (ev: MouseEvent) => void;
  onChange?: (ev: Event) => void;
  onInput?: (ev: Event) => void;
  onKeyDown?: (ev: KeyboardEvent) => void;
}

export function h(tag: string, props?: DomProps | null, ...children: DomChild[]): HTMLElement {
  const node = document.createElement(tag);
  if (props) {
    if (props.className) node.className = props.className;
    if (props.id) node.id = props.id;
    if (props.title) node.title = props.title;
    if (props.role) node.setAttribute("role", props.role);
    if (props.ariaLabel) node.setAttribute("aria-label", props.ariaLabel);
    if (props.ariaSelected !== undefined) node.setAttribute("aria-selected", String(props.ariaSelected));
    if (props.ariaExpanded !== undefined) node.setAttribute("aria-expanded", String(props.ariaExpanded));
    if (props.tabIndex !== undefined) node.tabIndex = props.tabIndex;
    if (props.htmlFor && node instanceof HTMLLabelElement) node.htmlFor = props.htmlFor;
    if (props.colSpan !== undefined && node instanceof HTMLTableCellElement) node.colSpan = props.colSpan;
    if (props.type !== undefined) {
      if (node instanceof HTMLButtonElement || node instanceof HTMLInputElement) {
        node.type = props.type;
      }
    }
    if (props.placeholder !== undefined) {
      if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) {
        node.placeholder = props.placeholder;
      }
    }
    if (props.rows !== undefined && node instanceof HTMLTextAreaElement) {
      node.rows = props.rows;
    }
    if (props.min !== undefined && node instanceof HTMLInputElement) {
      node.min = String(props.min);
    }
    if (props.max !== undefined && node instanceof HTMLInputElement) {
      node.max = String(props.max);
    }
    if (props.disabled !== undefined) {
      if (
        node instanceof HTMLButtonElement ||
        node instanceof HTMLInputElement ||
        node instanceof HTMLSelectElement ||
        node instanceof HTMLTextAreaElement
      ) {
        node.disabled = props.disabled;
      }
    }
    if (props.checked !== undefined && node instanceof HTMLInputElement) {
      node.checked = props.checked;
    }
    if (props.value !== undefined) {
      if (
        node instanceof HTMLInputElement ||
        node instanceof HTMLTextAreaElement ||
        node instanceof HTMLSelectElement
      ) {
        node.value = String(props.value);
      }
    }
    if (props.onClick) node.addEventListener("click", (ev) => props.onClick?.(ev as MouseEvent));
    if (props.onChange) node.addEventListener("change", (ev) => props.onChange?.(ev));
    if (props.onInput) node.addEventListener("input", (ev) => props.onInput?.(ev));
    if (props.onKeyDown) node.addEventListener("keydown", (ev) => props.onKeyDown?.(ev as KeyboardEvent));
  }
  appendChildren(node, children);
  return node;
}

export function appendChildren(parent: HTMLElement, children: DomChild[]): void {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === "string" || typeof child === "number") {
      parent.appendChild(document.createTextNode(String(child)));
    } else {
      parent.appendChild(child);
    }
  }
}

export function clearNode(node: HTMLElement): void {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

export function badge(text: string, tone: "neutral" | "accent" | "good" | "warn" | "danger" | "muted" = "neutral"): HTMLElement {
  return h("span", { className: tone === "neutral" ? "badge" : `badge ${tone}` }, text);
}

export function formatTime(iso: string | number | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatPercent(ratio: number): string {
  if (!Number.isFinite(ratio)) return "0%";
  return `${Math.round(ratio * 1000) / 10}%`;
}

export function confidenceLabel(level: ConfidenceLevel): string {
  if (level === "high") return "高可信";
  if (level === "medium") return "中可信";
  return "低可信";
}

export function confidenceTone(level: ConfidenceLevel): "good" | "warn" | "danger" {
  if (level === "high") return "good";
  if (level === "medium") return "warn";
  return "danger";
}

export function changeTypeLabel(value: string): string {
  return (CHANGE_TYPE_LABELS as Record<string, string>)[value] ?? value;
}

export function sourceTypeLabel(value: string): string {
  return (SOURCE_TYPE_LABELS as Record<string, string>)[value] ?? value;
}

export function lifecycleLabel(value: string): string {
  return (LIFECYCLE_STATE_LABELS as Record<string, string>)[value] ?? value;
}

export function preferenceLabelText(value: string): string {
  return (PREFERENCE_LABEL_LABELS as Record<string, string>)[value] ?? value;
}

export function reviewStatusLabel(value: string): string {
  return (REVIEW_STATUS_LABELS as Record<string, string>)[value] ?? value;
}

export function reviewStatusTone(status: ReviewStatus): "neutral" | "accent" | "good" | "warn" | "danger" | "muted" {
  if (status === "confirmed") return "good";
  if (status === "excluded") return "danger";
  if (status === "needs_review") return "warn";
  if (status === "deferred") return "muted";
  if (status === "superseded") return "muted";
  return "accent";
}

export function lengthRelationLabel(rel: LengthRelation): string {
  if (rel === "longer") return "变长";
  if (rel === "shorter") return "变短";
  return "等长";
}

export function correlationLabel(status: string): string {
  if (status === "correlated") return "已关联";
  if (status === "needs_review") return "待人工核对";
  if (status === "ambiguous") return "存在歧义";
  return "独立事件";
}

export function stabilizationLabel(basis: StabilizationBasis): string {
  switch (basis) {
    case "save":
      return "保存后稳定";
    case "paragraph_leave":
      return "离开段落后稳定";
    case "chapter_switch":
      return "切换章节时稳定";
    case "chapter_complete":
      return "章节完成时稳定";
    case "no_subsequent_overlap":
      return "无后续重叠编辑";
    case "author_confirmed":
      return "作者明确确认";
    case "manual":
      return "手动确认";
    default:
      return "尚未稳定";
  }
}

export function batchStatusLabel(status: ImportBatchStatus): string {
  switch (status) {
    case "pending":
      return "等待中";
    case "running":
      return "处理中";
    case "cancelled":
      return "已取消";
    case "completed":
      return "已完成";
    case "failed":
      return "失败";
  }
}

export function batchStatusTone(status: ImportBatchStatus): "neutral" | "accent" | "good" | "warn" | "danger" {
  if (status === "completed") return "good";
  if (status === "cancelled") return "warn";
  if (status === "failed") return "danger";
  if (status === "running") return "accent";
  return "neutral";
}

export function eventTypeLabel(eventType: string): string {
  const map: Record<string, string> = {
    "suggestion.proposed": "提出 AI 建议",
    "suggestion.accepted": "接受建议",
    "suggestion.rejected": "拒绝建议",
    "suggestion.undone": "撤销建议",
    "suggestion.redone": "重做建议",
    "suggestion.conflict": "产生冲突",
    "suggestion.invalid": "建议失效",
    "suggestion.dismissed": "忽略建议",
    "suggestion.feedback": "添加建议反馈",
    "document.saved": "保存文档",
    "document.checkpoint": "到达稳定点",
    "document.restored": "从历史恢复",
    "author.edited": "作者继续修改",
    "author.rewrote": "作者自行重写",
  };
  return map[eventType] ?? eventType;
}

export function outcomeLabel(key: string): string {
  const map: Record<string, string> = {
    accepted: "已接受",
    accepted_preserved: "接受并保留",
    accepted_author_edited: "接受并修改",
    accepted_undone: "接受后撤销",
    rejected: "已拒绝",
    rejected_original_preserved: "拒绝并保留原文",
    rejected_author_rewritten: "拒绝并重写",
    undone: "撤销",
    redone: "重做",
    conflict: "冲突",
    invalid: "失效",
    conflict_or_invalid: "冲突或失效",
    proposed: "待决策",
    author_direct_edit: "作者直接修改",
    restored_from_history: "从历史恢复",
  };
  return map[key] ?? map[key as TrajectoryState] ?? key;
}

export function exportTypeLabel(kind: string): string {
  if (kind === "preference_pairs") return "成对偏好数据集";
  if (kind === "full_trajectories") return "完整修改轨迹";
  if (kind === "metadata_only") return "仅统计与元数据（不含正文）";
  return kind;
}

export function buildSelectOptions(
  values: ReadonlyArray<{ value: string; label: string }>,
  current: string,
  onChange: (value: string) => void,
  ariaLabel?: string
): HTMLSelectElement {
  const select = h("select", {
    ariaLabel,
    onChange: (ev) => onChange((ev.target as HTMLSelectElement).value),
  }) as HTMLSelectElement;
  for (const item of values) {
    const opt = document.createElement("option");
    opt.value = item.value;
    opt.textContent = item.label;
    if (item.value === current) opt.selected = true;
    select.appendChild(opt);
  }
  return select;
}

export function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen)}…`;
}

export function isValidChangeType(val: string): val is ChangeType {
  return val in CHANGE_TYPE_LABELS;
}

export function isValidSourceType(val: string): val is VersionSourceType {
  return val in SOURCE_TYPE_LABELS;
}

export function isValidPreferenceLabel(val: string): val is PreferenceLabel {
  return val in PREFERENCE_LABEL_LABELS;
}
