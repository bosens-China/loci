# Loci CLI (`@boses/cli`)

Loci 将公开网页、GitHub 仓库和 OpenAPI 文档保存为带来源 URL 的本机 Markdown，供命令行、本机 Web UI 和 AI Agent 共用同一份本地文档库。

## 安装

环境要求：**Node.js >= 22.16**。npm 包名为 `@boses/cli`，安装后提供全局命令 `loci`（内置本机 Web UI 与 `use-loci` Skill）：

```bash
npm install -g @boses/cli
loci --version
```

## 快速使用

```bash
# 收录文档站点或公开 GitHub 仓库
loci fetch https://example.org/docs --scope /docs --wait
loci list --json

# 浏览目录树、混合检索并直接读取去重后的命中小节正文
loci tree <library> --query hooks --all
loci search hooks --library <library> --content --json
loci read /guide /reference/hooks --library <library>

# 可选：安装本机向量检索模型（minilm 或 bge-m3）
loci model list --json
loci model install minilm

# 接入编码 Agent 或启动本机 Web UI
loci setup codex
loci ui --no-open
```

## 命令与检索说明

- **抓取与状态**：`loci fetch` 和 `loci update` 默认后台启动，加 `--wait` 可在前台显示进度并等待完成；用 `loci cancel <library>` 取消运行中的抓取。`loci status [library]` 可查询进度、错误原因及失败页面明细（`--json` 通过 `failures` 返回）。两条抓取命令均支持 `--category <name>`、`--version <ver>`、`--http-concurrency <n>` 和 `--browser-concurrency <n>`（1–32）。
- **混合检索与小节直读**：搜索默认使用 SQLite FTS5 全文索引；通过 `loci model install <minilm|bge-m3>` 安装本机嵌入模型后，搜索会合并关键词与本地语义向量命中。传入 `--content` 可直接返回按库、文档与小节去重后的完整小节正文及原文 `url`，并用 `nextOffset` 与 `nextPageToken`（对应 `--offset` 与 `--page-token`）继续翻页。
- **分类与筛选**：`loci list --category 前端 --version v19 --json` 支持按分类和版本精确筛选，`loci category --json` 列出分类及关联库数；`loci category add <name>` 与 `loci category delete <name>` 用于维护分类。
- **Agent 与本机界面**：`loci setup [client]` 为主流编码 Agent 同步全局 `use-loci` Skill 与受管规则区块；`loci skills` 管理项目级或全局 Skill。`loci ui` 默认监听 `127.0.0.1:4520`，按 `Ctrl+C` 关闭。

## 环境与文档

`LOCI_DATA_DIR` 和 `LOCI_CACHE_DIR` 可分别覆盖本地数据目录与缓存目录（含受管浏览器、向量模型与更新检查缓存）。运行 `loci --help` 或 `loci <command> --help` 查看完整参数说明，详细文档请访问 https://bosens-china.github.io/loci/ 。
