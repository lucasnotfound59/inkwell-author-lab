# 作者实验室 · Author Lab（Inkwell 独立插件）

`Author Lab`（`author-lab` v0.1.0，Plugin API v1）是一款独立于 Inkwell 主程序的本地优先（Local-First）插件，面向长篇小说与剧本创作者，提供**编辑轨迹记录、历史版本只读导入与对齐、偏好数据人工核对、以及可复现的数据集导出**能力。

> **重要声明（非目标边界）**
> 本版本**不包含任何模型训练功能**，不引入 PyTorch/ML 依赖，不包含任何“训练进度”“模型准确率”“学习曲线”等虚构指标，默认**不联网**、默认**禁止跨作品共享**、默认**关闭实时采集**。

## 核心能力

1. **概览（Overview）**
   - 实时展示本地数据库内的真实统计：已导入作品、已分析章节、原始修改事件、候选偏好对、作者明确确认、待核对、已排除、可用于训练的数据。
   - 展示篇幅变化分布（变长/变短/等长）、接受/拒绝/撤销/冲突分布、数据质量指标、修改类型分布（13 类）、来源分布与章节分布。
   - 根据真实统计输出潜在数据偏差警告（例如篇幅缩短倾向、章节高度集中、隐式信号占比过高等）。

2. **修改轨迹（Trajectories）**
   - 在宿主授权且用户开启总开关与作品级采集开关后，持久化追踪从「原文 → AI 建议 → 决策时间线（接受/编辑/撤销/重做/拒绝/重写/冲突/失效/恢复）→ 作者最终版本」的完整轨迹。
   - 展示关联状态、对齐可信度、稳定判定依据与可信度，以及关联的每条建议级反馈标签与备注。

3. **历史版本（History）**
   - 支持本地多文件只读导入（`.docx` / `.md` / `.markdown` / `.txt`），不会修改任何原始稿件。
   - 支持从已授权的 Inkwell 作品中读取修订记录与快照。
   - 导入前提供可编辑暂存表，支持调整作品名、章节标题、版本名称、版本顺序、来源分类（6 类）、`已由作者确认` 与 `允许用于未来训练`。
   - 支持查看导入批次进度、取消导入及继续中断/已取消的批次。

4. **偏好数据（Pairs）**
   - 提供多维筛选（作品、章节、日期范围、修改类型、来源、反馈状态、审阅状态、可信度、训练授权、重复标记、篇幅关系、关键词）。
   - 提供审阅队列与详情卡片，支持 13 类可编辑修改类型标签与**五向偏好判断**（`原文更好` / `修改稿更好` / `都可以` / `都不喜欢` / `无法判断`），绝不强迫二选一。
   - 明确标注未确认样本与隐式弱标签样本；支持确认、排除、稍后处理、标记待核对、恢复、以及批量排除/恢复。

5. **设置与导出（Settings & Export）**
   - 独立控制总采集开关（默认关闭）、暂停开关与默认来源类型。
   - 按作品细粒度授权：历史版本导入、未来编辑采集、训练用途授权彼此独立，默认全部关闭。
   - 支持 3 种导出类型（`preference_pairs`、`full_trajectories`、`metadata_only`）与 3 种格式（`JSONL`、`JSON`、`CSV`），强制经过「预览 → 确认导出并下载」两步流程。
   - 支持删除单部作品的插件数据或清空 Author Lab 全部数据（绝不影响 Inkwell 原始作品）。

## 独立架构

- **零运行时依赖**：仅使用 Node.js 24 内置模块（`node:sqlite`、`node:zlib`、`node:crypto`、`node:fs`、`node:path`、`node:module`）。
- **零 Inkwell 内部代码依赖**：仅通过版本化插件接口（`PluginContext` v1）与宿主通信，UI 通过沙盒 `iframe` 的随机通道 `postMessage` 与主框架交互。
- **独立数据库**：所有记录存储在插件专属数据目录 `<plugin-data>/author-lab/author-lab.sqlite` 中，与 Inkwell 正文库完全隔离。

## 目录结构

```text
inkwell-author-lab/
├── manifest.json            # 插件清单（apiVersion: 1）
├── package.json             # 独立脚本定义（零生产依赖）
├── tsconfig.json            # 独立严格 TypeScript 配置
├── shared/
│   └── types.ts             # 领域类型、中文标签、RPC 契约
├── server/
│   ├── db.ts                # 独立 SQLite 数据库与迁移（10 张业务表 + 1 张 schema_migrations 迁移表）
│   ├── utils.ts             # 确定性哈希、CSV 转义与通用工具
│   ├── alignment.ts         # 段落对齐（含 1:N 拆分、N:1 合并、移动）
│   ├── classifier.ts        # 13 类修改分类与导出资格判定
│   ├── dedup.ts             # 跨版本重复检测与血缘 group_id 分配
│   ├── trajectory.ts        # 编辑轨迹关联引擎
│   ├── importers.ts         # DOCX / MD / TXT 与 Inkwell 历史导入器
│   ├── analytics.ts         # 真实统计、筛选查询与偏差提醒
│   ├── reviews.ts           # 样本人工审阅、批量排除与恢复
│   ├── exporter.ts          # 确定性预览与 JSONL/JSON/CSV 导出
│   └── index.ts             # 插件入口（activate / deactivate）
├── src/
│   ├── index.html           # 独立 HTML 壳（无外部 CDN）
│   ├── styles.css           # 匹配 Inkwell 的克制纸感明暗双主题
│   ├── bridge.ts            # postMessage 宿主通信桥
│   ├── dom.ts               # 安全 DOM 构建与中文标签格式化
│   └── app.ts               # 5 页独立中文 UI
├── scripts/
│   ├── build.mjs            # 零依赖构建与 ZIP 打包脚本
│   └── generate-sample.mjs  # 虚构中文示例数据生成器
├── tests/                   # node:test 自动化测试
└── docs/
    ├── README.md
    ├── install-guide.md
    ├── schema.md
    ├── jsonl-spec.md
    └── samples/             # 100% 虚构示例导出（由 npm run sample 生成）
```

## 构建与测试

在 `plugins/author-lab/` 目录下运行（要求 Node.js >= 24）：

```sh
npm run build   # 生成 dist/package/、dist/inkwell-author-lab-0.1.0.zip 与 dist/SHA256SUMS
npm test        # 运行 node:test 测试套件
npm run sample  # 使用 100% 虚构中文文本生成 docs/samples/ 示例文件
```

## 文档导航

- [安装、授权与卸载指南](./install-guide.md)
- [SQLite 数据库结构说明](./schema.md)
- [导出格式规范（JSONL / JSON / CSV）](./jsonl-spec.md)
