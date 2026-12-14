# Loci CLI (`@boses/cli`)

面向 AI Agent 的本地优先技术文档知识库。通过 **Skill + CLI** 让 AI 按项目依赖版本查阅本地文档原文，并内置本机 Web UI 方便随时查看和管理。

## 安装

需要 **Node.js >= 22.16**。全局安装后即可使用 `loci` 命令、内置 `use-loci` Skill 与本机 Web UI：

```bash
npm install -g @boses/cli
loci --version
```

## 接入 AI

支持 `codex`、`cursor`、`vscode`、`claude-code`、`antigravity` 和 `pi`：

```bash
# 一键同步全局 use-loci Skill 与受管规则（省略客户端可交互选择）
loci setup
loci setup codex
loci setup status

# 或仅在当前项目 / 全局目录安装 use-loci Skill
loci skills add use-loci
loci skills add use-loci --agent cursor --global
```

接入后直接向 AI 提问即可，AI 会按项目依赖版本自动检索本地原文，并在缺库时按需收录。如需开启本机向量混合检索或抓取纯前端渲染站点，可按需安装可选组件：

```bash
loci model install minilm
loci browser install
```

## 本机 Web UI

```bash
loci ui
loci ui --port 0 --no-open
```

`loci ui` 默认监听 `http://127.0.0.1:4520`，与 CLI 共用同一份本地 SQLite 数据。可在浏览器中浏览和编辑文档库、查看抓取进度与失败明细、检查 Agent 接入状态，以及管理检索模型、浏览器和 ZIP 备份。

## 环境与帮助

`LOCI_DATA_DIR` 和 `LOCI_CACHE_DIR` 可分别覆盖本地数据目录与缓存目录。运行 `loci --help` 或 `loci <command> --help` 查看完整参数说明，项目主页见 [GitHub 仓库](https://github.com/bosens-China/loci)。
