# Inkwell Author Lab（作者实验室）

`Inkwell Author Lab`（`author-lab` v0.1.0，Plugin API v1）是一款独立于 Inkwell 本体的本地优先（Local-First）可选插件，用于：

- 关联完整修改轨迹（接受、保留、二次修改、撤销/重做、拒绝、自行重写、冲突与恢复）
- 只读导入并多层次对齐历史版本（`.docx` / `.md` / `.markdown` / `.txt` 及 Inkwell 历史快照）
- 审阅、筛选与分析作者偏好数据（13 类修改类型 + 五向偏好判断 + 偏差提示）
- 确定性、可复现地导出 JSONL / JSON / CSV 数据集（含不含正文的元数据导出）

> **边界说明**：本版本仅提供数据采集、处理、管理与导出基础设施，**不包含模型训练**、LoRA/DPO/Reward Model、PyTorch 等机器学习依赖，**默认不联网**、**默认禁止跨作品共享**、**默认关闭采集开关**。

## 快速安装

1. 前往 [GitHub Releases](https://github.com/lucasnotfound59/inkwell-author-lab/releases/latest) 下载 `inkwell-author-lab-0.1.0.zip` 与 `SHA256SUMS`。
2. （可选）校验安装包完整性：

   ```bash
   shasum -a 256 -c SHA256SUMS
   ```

3. 打开 Inkwell，进入 **设置 → 插件管理**，选择下载的 `inkwell-author-lab-0.1.0.zip`。
4. 核对插件请求的 5 项权限并确认安装。
5. 启用插件后，在 Inkwell 宿主侧为目标作品勾选读取/订阅授权，并在作者实验室 **设置与导出** 中按需开启总采集开关及单作品细分授权。

详细步骤与卸载/数据管理说明见 [docs/install-guide.md](docs/install-guide.md)。

## 本地开发与构建

要求：Node.js >= 24.0.0（零第三方运行时依赖，仅使用 Node 内建模块）。

```bash
# 运行全部自动化测试
npm test

# 生成虚构故事示例数据集（docs/samples/）
npm run sample

# 构建独立可安装插件包（dist/inkwell-author-lab-0.1.0.zip 与 dist/SHA256SUMS）
npm run build
```

## 文档

- [插件概览与架构](docs/README.md)
- [安装、卸载与数据管理说明](docs/install-guide.md)
- [独立 SQLite 数据库 Schema](docs/schema.md)
- [JSONL / JSON / CSV 导出规范](docs/jsonl-spec.md)
- 虚构示例数据集（《雾灯站》）：[preference-pairs.jsonl](docs/samples/preference-pairs.jsonl)、[trajectories.jsonl](docs/samples/trajectories.jsonl)、[metadata-only.json](docs/samples/metadata-only.json)
