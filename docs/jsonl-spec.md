# 导出格式规范（JSONL / JSON / CSV）

本规范定义 `Author Lab` 导出器的 3 种数据集类型、3 种序列化格式、字段含义、默认过滤规则及确定性复现保证。

## 1. 导出类型与文件命名

文件名规则：

```text
author-lab-<export-type-kebab>-<determinismKey前8位>.<ext>
```

| 导出类型 (`exportType`) | 文件名前缀 | 说明 | 是否包含正文 |
| --- | --- | --- | --- |
| `preference_pairs` | `author-lab-preference-pairs-` | 成对偏好数据集，用于后续离线分析或经作者授权的偏好对齐研究 | 是 |
| `full_trajectories` | `author-lab-full-trajectories-` | 完整修改轨迹与原子事件时间线 | 是 |
| `metadata_only` | `author-lab-metadata-only-` | 仅统计与元数据（**零正文模式**） | **否** |

支持格式 (`format`)：
- `jsonl`：每行一个 UTF-8 JSON 对象（`application/x-ndjson`）。
- `json`：格式化 JSON 数组（`application/json`）。
- `csv`：带表头的 RFC 4180 转义 CSV，数组与对象字段序列化为 JSON 字符串（`text/csv;charset=utf-8`）。

## 2. 确定性复现保证

- 导出前按 `sample_id`（或 `trajectory_id`）字典序严格排序。
- `sample_id` 与 `group_id` 均由内容与血缘信息通过 SHA-256 确定性计算。
- `determinismKey` 由导出选项与有序 ID 列表做 SHA-256 截取前 24 位十六进制字符。
- 相同数据库状态与相同导出参数，重复导出得到的 `content`、`sha256`、`determinismKey` 完全一致。

## 3. 默认过滤规则（`preference_pairs`）

未勾选任何放宽选项时，仅导出同时满足以下全部条件的记录：
1. `superseded === false`（未被后续编辑替代）
2. `excluded === false`（未被作者排除）
3. `is_duplicate === false`（非跨版本重复样本）
4. `author_confirmed === true`（已由作者明确确认）
5. `training_allowed === true`（作者明确授权用于训练）
6. `review_status === "confirmed"`
7. 正负例清晰（`chosen` 与 `rejected` 非空且不相同，`preference_label` 明确）
8. 未确认的 AI 生成内容（`source_type === "ai_unconfirmed"` 且 `!author_confirmed`）**绝对不会**自动进入 `chosen`。

显式放宽选项（默认全部**未勾选**）：
- `includeUnconfirmed`：包含未确认样本（仍禁止未确认 AI 内容自动成为 `chosen`）。
- `includeWeakLabels`：包含隐式信号 / 弱标签样本。
- `includeExcluded` / `includeDuplicates`：包含已排除 / 重复样本。

## 4. 字段定义

### 4.1 `preference_pairs`（27 字段）

`sample_id`, `group_id`, `work_id`, `chapter_id`, `source_type`, `origin_kind`, `alignment_kind`, `alignment_confidence`, `change_type`, `context_before`, `context_after`, `original_text`, `revised_text`, `final_text`, `chosen`, `rejected`, `preference_label`, `label_strength`, `author_confirmed`, `training_allowed`, `length_delta`, `length_relation`, `feedback_tags`, `provider`, `model`, `policy`, `created_at`

关键字段说明：
- `source_type`：`author_original` | `author_revision` | `ai_assisted` | `ai_unconfirmed` | `other_editor` | `unknown`
- `origin_kind`：`live`（实时采集）| `history`（历史导入）
- `change_type`：13 类之一（`style_adjustment`, `emotional_expression`, `pacing_adjustment`, `dialogue_adjustment`, `rhetoric_adjustment`, `narrative_pov`, `characterization`, `plot_change`, `worldbuilding_fix`, `timeline_fix`, `typo_fix`, `formatting_change`, `unknown`）
- `preference_label`：`original_better` | `revised_better` | `both_acceptable` | `neither` | `undecided`
- `label_strength`：`explicit` | `implicit` | `none`
- `length_relation`：`longer` | `shorter` | `equal`

### 4.2 `full_trajectories`（26 字段）

`trajectory_id`, `group_id`, `work_id`, `chapter_id`, `doc_path`, `suggestion_id`, `source_type`, `lifecycle_state`, `correlation_status`, `alignment_confidence`, `stabilization_basis`, `stabilization_confidence`, `change_type`, `context_before`, `context_after`, `original_text`, `proposed_text`, `final_text`, `provider`, `model`, `policy`, `event_count`, `events`, `feedback`, `started_at`, `updated_at`

- `events[]`：`id`, `event_type`, `source_type`, `state_before`, `state_after`, `basis`, `confidence`, `created_at`
- `feedback[]`：`suggestion_id`, `tags`, `note`, `created_at`

### 4.3 `metadata_only`（24 字段，零正文）

`sample_id`, `group_id`, `work_id`, `chapter_id`, `origin_kind`, `source_type`, `alignment_kind`, `alignment_confidence`, `change_type`, `preference_label`, `label_strength`, `author_confirmed`, `training_allowed`, `review_status`, `excluded`, `is_duplicate`, `length_delta`, `length_relation`, `feedback_tag_count`, `has_feedback_note`, `provider`, `model`, `policy`, `created_at`

不包含任何正文、上下文、提示词、AI 回复、反馈备注或审阅备注文本。

## 5. 虚构示例

以下示例使用 100% 虚构的海边灯塔短篇片段，仅供格式说明：

### `preference_pairs`（JSONL 单行）

```json
{"sample_id":"smp_example_001","group_id":"grp_example_001","work_id":"work-lighthouse-demo","chapter_id":"ch-01","source_type":"ai_assisted","origin_kind":"live","alignment_kind":"live_suggestion","alignment_confidence":"high","change_type":"pacing_adjustment","context_before":"海雾在黄昏前涌上防波堤。","context_after":"他把黄铜钥匙放进大衣口袋。","original_text":"他站起身来，缓缓走到窗前，心里觉得一阵说不出的难过，然后抬头望向远处那盏正在闪着微弱光芒的灯塔。","revised_text":"他走到窗前，望着雾里的灯塔。","final_text":"他走到窗前，望着雾里时明时暗的灯塔。","chosen":"他走到窗前，望着雾里时明时暗的灯塔。","rejected":"他站起身来，缓缓走到窗前，心里觉得一阵说不出的难过，然后抬头望向远处那盏正在闪着微弱光芒的灯塔。","preference_label":"revised_better","label_strength":"explicit","author_confirmed":true,"training_allowed":true,"length_delta":-30,"length_relation":"shorter","feedback_tags":["过度解释"],"provider":"demo-provider","model":"demo-model","policy":"polish","created_at":"2026-01-01T00:00:00.000Z"}
```

### `metadata_only`（JSONL 单行）

```json
{"sample_id":"smp_example_001","group_id":"grp_example_001","work_id":"work-lighthouse-demo","chapter_id":"ch-01","origin_kind":"live","source_type":"ai_assisted","alignment_kind":"live_suggestion","alignment_confidence":"high","change_type":"pacing_adjustment","preference_label":"revised_better","label_strength":"explicit","author_confirmed":true,"training_allowed":true,"review_status":"confirmed","excluded":false,"is_duplicate":false,"length_delta":-30,"length_relation":"shorter","feedback_tag_count":1,"has_feedback_note":false,"provider":"demo-provider","model":"demo-model","policy":"polish","created_at":"2026-01-01T00:00:00.000Z"}
```

由真实管线生成的完整虚构示例文件见 `docs/samples/`（可通过 `npm run sample` 重新生成）。
