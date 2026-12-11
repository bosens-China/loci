# Loci

Loci 是一个本地优先的技术文档知识库，将公开技术文档收录为带来源 URL 的本地 Markdown 与 SQLite 索引，供终端 `loci` CLI、本机 Web UI 和 AI Agent 共同检索、阅读与维护。

## 安装与快速上手

需要 **Node.js >= 22.16**。全局安装 npm 包 `@boses/cli` 后即可使用 `loci` 命令（内置本机 Web UI 与 `use-loci` Skill）：

```bash
npm install -g @boses/cli
loci --version
```

常用命令示例：

```bash
# 抓取文档站点或公开 GitHub 仓库（加 --wait 在前台等待完成）
loci fetch https://rspress.rs/guide/introduction.html --pages --name rspress --wait

# 搜索并直接读取去重后的完整命中小节与原文 URL
loci search Rspress --library rspress --content --json

# 可选：安装本机向量模型（minilm 或 bge-m3），启用关键词 + 语义混合检索
loci model install minilm

# 一键为编码 Agent 同步全局 Skill 与规则，或启动本机 Web UI
loci setup codex
loci ui
```

## 核心特性

- **多来源抓取**：自动识别公开 GitHub 仓库、`llms.txt`、OpenAPI / Swagger、Sitemap 与普通文档站点，支持指定页面精确抓取与增量刷新。
- **混合检索与小节直读**：结合 SQLite FTS5 全文检索与可选本机向量检索（`MiniLM` / `BGE-M3`），支持目录树裁剪、跨库搜索及 `--content` 去重小节正文直读（配合 `nextOffset` 与 `nextPageToken` 稳定续页）。
- **多入口共用**：CLI 与本机 Web UI 共享同一份本地 SQLite 数据、向量索引和库级锁，支持分类、多版本并存、按小节编辑 Markdown 与 ZIP 备份恢复。
- **Agent 接入**：内置 `use-loci` Skill 与受管全局规则区块，一键接入 Codex、Cursor、Claude Code、VS Code、Antigravity 与 Pi。

## 文档

完整安装说明、命令参考与 Agent 接入指南请访问：

https://bosens-china.github.io/loci/

## 许可证

[MIT](./LICENSE)
