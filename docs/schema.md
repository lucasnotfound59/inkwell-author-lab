# SQLite 数据库结构说明

`Author Lab` 使用 Node.js 24 内置的 `node:sqlite`（`DatabaseSync`），数据库位于插件专属数据目录：

```text
<plugin-data>/author-lab/author-lab.sqlite
```

## 数据库安全与连接配置

每次打开数据库时自动执行：

```sql
PRAGMA foreign_keys = ON;
PRAGMA trusted_schema = OFF;
PRAGMA busy_timeout = 5000;
PRAGMA journal_mode = WAL; -- 非 :memory: 模式
```

版本迁移通过 `PRAGMA user_version` 与 `schema_migrations` 表共同追踪（当前 `SCHEMA_VERSION = 1`）。

## 表清单（共 11 张，含迁移表 `schema_migrations` 与 10 张业务表）

### 1. `schema_migrations`

记录已执行的数据库迁移版本。

| 列名 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| `version` | `INTEGER` | `PRIMARY KEY` | 迁移版本号 |
| `name` | `TEXT` | `NOT NULL` | 迁移名称 |
| `applied_at` | `TEXT` | `NOT NULL` | 应用时间（ISO-8601） |

### 2. `source_documents`

导入的源文档元数据（不包含完整正文，正文保存在 `document_versions`）。

| 列名 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| `id` | `TEXT` | `PRIMARY KEY` | 文档 ID |
| `work_id` | `TEXT` | `NOT NULL` | 作品 ID |
| `work_name` | `TEXT` | `NOT NULL` | 作品名称 |
| `chapter_id` | `TEXT` | `NOT NULL` | 章节 ID |
| `chapter_title` | `TEXT` | `NOT NULL` | 章节标题 |
| `source_path` | `TEXT` | `NOT NULL` | 源文件名或相对路径 |
| `source_format` | `TEXT` | `NOT NULL` | 格式（`docx` / `md` / `txt` / `inkwell-snapshot` / `inkwell-current`） |
| `content_hash` | `TEXT` | `NOT NULL` | 内容 SHA-256 |
| `char_count` | `INTEGER` | `NOT NULL DEFAULT 0` | 字符数 |
| `imported_at` | `TEXT` | `NOT NULL` | 导入时间 |

- 唯一约束：`UNIQUE(work_id, chapter_id, content_hash)`（保证重复导入幂等）
- 索引：`idx_source_documents_work(work_id, chapter_id)`、`idx_source_documents_hash(content_hash)`

### 3. `document_versions`

各章节的具体版本快照正文与来源标记。

| 列名 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| `id` | `TEXT` | `PRIMARY KEY` | 版本 ID |
| `document_id` | `TEXT` | `NOT NULL REFERENCES source_documents(id) ON DELETE CASCADE` | 所属源文档 |
| `work_id` | `TEXT` | `NOT NULL` | 作品 ID |
| `work_name` | `TEXT` | `NOT NULL` | 作品名称 |
| `chapter_id` | `TEXT` | `NOT NULL` | 章节 ID |
| `chapter_title` | `TEXT` | `NOT NULL` | 章节标题 |
| `version_label` | `TEXT` | `NOT NULL` | 版本标签（如“初稿”“二稿”） |
| `version_order` | `INTEGER` | `NOT NULL DEFAULT 1` | 版本顺序 |
| `source_type` | `TEXT` | `NOT NULL DEFAULT 'unknown'` | 来源类型 |
| `author_confirmed` | `INTEGER` | `NOT NULL DEFAULT 0` | 是否作者确认（0/1） |
| `training_allowed` | `INTEGER` | `NOT NULL DEFAULT 0` | 是否允许训练（0/1） |
| `content_hash` | `TEXT` | `NOT NULL` | 正文 SHA-256 |
| `text_content` | `TEXT` | `NOT NULL` | 版本正文 |
| `char_count` | `INTEGER` | `NOT NULL DEFAULT 0` | 字符数 |
| `parent_version_id` | `TEXT` | 可空 | 上一版本 ID |
| `host_revision_id` | `TEXT` | 可空 | Inkwell 宿主修订 ID |
| `created_at` | `TEXT` | `NOT NULL` | 创建时间 |

- 唯一约束：`UNIQUE(work_id, chapter_id, content_hash, version_order)`
- 索引：`idx_document_versions_work_chapter(work_id, chapter_id, version_order)`、`idx_document_versions_hash(content_hash)`

### 4. `edit_trajectories`

持久化保存编辑轨迹（跨文档切换与重启不丢失）。

| 列名 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| `id` | `TEXT` | `PRIMARY KEY` | 轨迹 ID |
| `group_id` | `TEXT` | `NOT NULL` | 血缘分组 ID |
| `work_id` | `TEXT` | `NOT NULL` | 作品 ID |
| `work_name` | `TEXT` | `NOT NULL` | 作品名称 |
| `chapter_id` | `TEXT` | `NOT NULL` | 章节 ID |
| `chapter_title` | `TEXT` | `NOT NULL` | 章节标题 |
| `doc_path` | `TEXT` | `NOT NULL` | 文档路径 |
| `suggestion_id` | `TEXT` | 可空 | 关联建议 ID |
| `conversation_id` | `TEXT` | 可空 | 关联对话 ID |
| `entry_id` | `TEXT` | 可空 | 关联回复条目 ID |
| `provider` / `model` / `policy` | `TEXT` | 可空 | 建议来源模型信息 |
| `document_version` / `base_hash` | `TEXT` | 可空 | 基准版本与哈希 |
| `source_type` | `TEXT` | `NOT NULL DEFAULT 'unknown'` | 来源类型 |
| `lifecycle_state` | `TEXT` | `NOT NULL` | 生命周期状态（9 种枚举） |
| `correlation_status` | `TEXT` | `NOT NULL DEFAULT 'standalone'` | 关联状态 |
| `alignment_confidence` | `TEXT` | `NOT NULL DEFAULT 'medium'` | 对齐可信度（high/medium/low） |
| `stabilization_basis` | `TEXT` | `NOT NULL DEFAULT 'none'` | 稳定判定依据 |
| `stabilization_confidence` | `TEXT` | `NOT NULL DEFAULT 'low'` | 稳定可信度 |
| `from_offset` / `to_offset` | `INTEGER` | 可空 | 字符偏移范围 |
| `paragraph_from` / `paragraph_to` | `INTEGER` | 可空 | 段落偏移范围 |
| `context_before` / `context_after` | `TEXT` | `NOT NULL DEFAULT ''` | 上下文片段 |
| `original_text` / `proposed_text` / `final_text` | `TEXT` | `NOT NULL DEFAULT ''` | 原文 / 建议 / 最终稿 |
| `change_type` | `TEXT` | `NOT NULL DEFAULT 'unknown'` | 修改类型（13 类） |
| `note` | `TEXT` | `NOT NULL DEFAULT ''` | 备注 |
| `started_at` / `updated_at` | `TEXT` | `NOT NULL` | 起止时间 |

- 索引：`idx_edit_trajectories_work_doc`、`idx_edit_trajectories_suggestion`、`idx_edit_trajectories_state`、`idx_edit_trajectories_group`

### 5. `edit_events`

某条轨迹下的原子状态迁移事件时间线。

| 列名 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| `id` | `TEXT` | `PRIMARY KEY` | 事件 ID |
| `trajectory_id` | `TEXT` | `NOT NULL REFERENCES edit_trajectories(id) ON DELETE CASCADE` | 所属轨迹 |
| `work_id` / `chapter_id` | `TEXT` | `NOT NULL` | 作品与章节 ID |
| `event_type` | `TEXT` | `NOT NULL` | 事件类型 |
| `source_type` | `TEXT` | `NOT NULL DEFAULT 'unknown'` | 来源类型 |
| `state_before` | `TEXT` | 可空 | 变更前状态 |
| `state_after` | `TEXT` | `NOT NULL` | 变更后状态 |
| `before_text` / `after_text` | `TEXT` | `NOT NULL DEFAULT ''` | 变更前后文本 |
| `from_offset` / `to_offset` | `INTEGER` | 可空 | 字符范围 |
| `paragraph_from` / `paragraph_to` | `INTEGER` | 可空 | 段落范围 |
| `reason` / `basis` | `TEXT` | `NOT NULL DEFAULT ''` | 原因与关联依据 |
| `confidence` | `TEXT` | `NOT NULL DEFAULT 'medium'` | 可信度 |
| `content_hash` | `TEXT` | 可空 | 关联文档哈希 |
| `created_at` | `TEXT` | `NOT NULL` | 发生时间 |

- 索引：`idx_edit_events_trajectory(trajectory_id, created_at)`、`idx_edit_events_work(work_id, created_at)`

### 6. `preference_pairs`

候选与已确认的偏好对比样本。

| 列名 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| `sample_id` | `TEXT` | `PRIMARY KEY` | 确定性 SHA-256 样本 ID |
| `group_id` | `TEXT` | `NOT NULL` | 血缘分组 ID |
| `work_id` / `work_name` / `chapter_id` / `chapter_title` | `TEXT` | `NOT NULL` | 归属信息 |
| `doc_path` | `TEXT` | `NOT NULL DEFAULT ''` | 文档路径 |
| `trajectory_id` | `TEXT` | `REFERENCES edit_trajectories(id) ON DELETE SET NULL` | 关联轨迹 |
| `source_version_id` / `target_version_id` | `TEXT` | `REFERENCES document_versions(id) ON DELETE SET NULL` | 来源/目标版本 |
| `origin_kind` | `TEXT` | `NOT NULL DEFAULT 'history'` | `live` 或 `history` |
| `source_type` | `TEXT` | `NOT NULL DEFAULT 'unknown'` | 来源类型 |
| `alignment_kind` | `TEXT` | `NOT NULL DEFAULT 'one_to_one'` | 对齐类型（含 1:N / N:1 / moved） |
| `alignment_confidence` | `TEXT` | `NOT NULL DEFAULT 'medium'` | 对齐可信度 |
| `change_type` | `TEXT` | `NOT NULL DEFAULT 'unknown'` | 主修改类型 |
| `change_reasons_json` | `TEXT` | `NOT NULL DEFAULT '[]'` | 分类依据 JSON 数组 |
| `secondary_change_types_json` | `TEXT` | `NOT NULL DEFAULT '[]'` | 次要修改类型 JSON 数组 |
| `context_before` / `context_after` | `TEXT` | `NOT NULL DEFAULT ''` | 上下文 |
| `original_text` / `revised_text` / `final_text` | `TEXT` | `NOT NULL DEFAULT ''` | 原文 / 修改稿 / 最终稿 |
| `chosen_text` / `rejected_text` | `TEXT` | `NOT NULL DEFAULT ''` | 正例 / 负例 |
| `preference_label` | `TEXT` | `NOT NULL DEFAULT 'undecided'` | 五向偏好标签 |
| `label_strength` | `TEXT` | `NOT NULL DEFAULT 'implicit'` | `explicit` / `implicit` / `none` |
| `author_confirmed` | `INTEGER` | `NOT NULL DEFAULT 0` | 是否作者确认 |
| `training_allowed` | `INTEGER` | `NOT NULL DEFAULT 0` | 是否允许训练 |
| `review_status` | `TEXT` | `NOT NULL DEFAULT 'pending'` | 审阅状态 |
| `excluded` / `exclude_reason` | `INTEGER` / `TEXT` | 默认 `0` / `''` | 是否排除及原因 |
| `superseded` | `INTEGER` | `NOT NULL DEFAULT 0` | 是否已被后续编辑替代 |
| `is_duplicate` / `duplicate_of_sample_id` | `INTEGER` / `TEXT` | 默认 `0` / 可空 | 重复标记与指向 |
| `dedup_fingerprint` | `TEXT` | `NOT NULL DEFAULT ''` | 去重指纹 |
| `length_delta` / `length_relation` | `INTEGER` / `TEXT` | 默认 `0` / `'equal'` | 长度差与 `longer`/`shorter`/`equal` |
| `provider` / `model` / `policy` | `TEXT` | 可空 | 模型信息 |
| `feedback_tags_json` / `feedback_note` | `TEXT` | `NOT NULL DEFAULT '[]'` / `''` | 反馈标签与备注 |
| `review_note` | `TEXT` | `NOT NULL DEFAULT ''` | 人工审阅备注 |
| `created_at` / `updated_at` | `TEXT` | `NOT NULL` | 时间戳 |

- 索引：`idx_preference_pairs_work`、`idx_preference_pairs_review`、`idx_preference_pairs_group`、`idx_preference_pairs_fingerprint`、`idx_preference_pairs_trajectory`

### 7. `author_feedback`

单条 AI 建议的轻量反馈标签与备注。

| 列名 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| `id` | `TEXT` | `PRIMARY KEY` | 反馈 ID |
| `suggestion_id` | `TEXT` | `NOT NULL` | 对应建议 ID |
| `trajectory_id` | `TEXT` | `REFERENCES edit_trajectories(id) ON DELETE SET NULL` | 关联轨迹 |
| `sample_id` | `TEXT` | `REFERENCES preference_pairs(sample_id) ON DELETE SET NULL` | 关联样本 |
| `work_id` / `chapter_id` | `TEXT` | `NOT NULL` | 归属 |
| `tags_json` | `TEXT` | `NOT NULL DEFAULT '[]'` | 反馈标签列表 |
| `note` | `TEXT` | `NOT NULL DEFAULT ''` | 备注文本 |
| `created_at` | `TEXT` | `NOT NULL` | 创建时间 |

- 索引：`idx_author_feedback_suggestion`、`idx_author_feedback_work`

### 8. `sample_reviews`

作者在「偏好数据」页面执行每次审阅操作的审计历史。

| 列名 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| `id` | `TEXT` | `PRIMARY KEY` | 审阅记录 ID |
| `sample_id` | `TEXT` | `NOT NULL REFERENCES preference_pairs(sample_id) ON DELETE CASCADE` | 目标样本 |
| `work_id` | `TEXT` | `NOT NULL` | 作品 ID |
| `action` | `TEXT` | `NOT NULL` | 动作类型 |
| `previous_status` / `new_status` | `TEXT` | 可空 / `NOT NULL` | 审阅状态变更 |
| `previous_label` / `new_label` | `TEXT` | 可空 | 偏好标签变更 |
| `change_type` | `TEXT` | 可空 | 修改类型 |
| `training_allowed` | `INTEGER` | `NOT NULL DEFAULT 0` | 训练授权状态 |
| `note` | `TEXT` | `NOT NULL DEFAULT ''` | 审阅备注 |
| `created_at` | `TEXT` | `NOT NULL` | 时间戳 |

- 索引：`idx_sample_reviews_sample(sample_id, created_at)`、`idx_sample_reviews_work(work_id)`

### 9. `import_batches`

历史导入批次与断点续导进度。

| 列名 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| `id` | `TEXT` | `PRIMARY KEY` | 批次 ID |
| `batch_type` | `TEXT` | `NOT NULL DEFAULT 'files'` | `files` 或 `inkwell` |
| `work_id` / `work_name` | `TEXT` | `NOT NULL` | 作品信息 |
| `status` | `TEXT` | `NOT NULL DEFAULT 'pending'` | `pending` / `running` / `cancelled` / `completed` / `failed` |
| `total_items` / `processed_items` / `skipped_items` | `INTEGER` | `NOT NULL DEFAULT 0` | 计数 |
| `pairs_created` / `duplicates_found` | `INTEGER` | `NOT NULL DEFAULT 0` | 产出与重复数 |
| `cursor_index` | `INTEGER` | `NOT NULL DEFAULT 0` | 当前处理游标（支持取消后继续） |
| `payload_json` | `TEXT` | `NOT NULL DEFAULT '[]'` | 暂存待导入载荷 |
| `error_message` | `TEXT` | `NOT NULL DEFAULT ''` | 错误摘要 |
| `created_at` / `updated_at` | `TEXT` | `NOT NULL` | 时间戳 |

- 索引：`idx_import_batches_work(work_id, created_at)`、`idx_import_batches_status(status)`

### 10. `export_history`

导出记录及可复现性哈希摘要。

| 列名 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| `id` | `TEXT` | `PRIMARY KEY` | 导出 ID |
| `export_type` | `TEXT` | `NOT NULL` | `preference_pairs` / `full_trajectories` / `metadata_only` |
| `format` | `TEXT` | `NOT NULL` | `jsonl` / `json` / `csv` |
| `work_id` | `TEXT` | 可空 | 作品筛选范围 |
| `filename` | `TEXT` | `NOT NULL` | 生成文件名 |
| `sample_count` | `INTEGER` | `NOT NULL DEFAULT 0` | 实际导出条数 |
| `include_unconfirmed` / `include_weak_labels` | `INTEGER` | `NOT NULL DEFAULT 0` | 显式放宽开关 |
| `sha256` | `TEXT` | `NOT NULL` | 导出内容 SHA-256 |
| `determinism_key` | `TEXT` | `NOT NULL` | 参数与有序 ID 组合哈希 |
| `exported_at` | `TEXT` | `NOT NULL` | 导出时间 |

- 索引：`idx_export_history_work(work_id, exported_at)`

### 11. `plugin_settings`

插件全局设置及按作品细粒度授权 JSON。

| 列名 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| `key` | `TEXT` | `PRIMARY KEY` | 默认 `'global_settings'` |
| `value_json` | `TEXT` | `NOT NULL` | `PluginSettings` JSON |
| `updated_at` | `TEXT` | `NOT NULL` | 更新时间 |

默认配置（全部安全关闭）：
- `captureEnabled: false`
- `paused: false`
- `crossWorkSharing: false`
- `networkAllowed: false`（不可开启）
- `defaultSourceType: "unknown"`
- `works: {}`（每部作品的 `allowHistoryImport`、`allowLiveCapture`、`allowTraining` 默认均为 `false`）

## 隐私与隔离约束

- 插件数据按 `work_id` 严格隔离，支持 `deleteWorkData(workId)` 级联清理单部作品全部记录与授权。
- `wipeAllData()` 清空上述全部 10 张业务表并恢复默认设置。
- 内部 `safeLog()` 永远不记录正文、提示词、AI 回复、Token 或密钥。
