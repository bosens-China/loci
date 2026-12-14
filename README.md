# Loci

面向 AI Agent 的本地优先技术文档知识库，通过 **Skill + CLI** 供 AI 检索本地原文，并内置本机 Web UI 方便随时查看。

## 为什么做 Loci

AI 写代码时经常依赖旧记忆，容易用错依赖版本或编造不存在的参数。临时联网搜索结果不稳定，也不方便反复查阅和核对出处。

Loci 把公开技术文档按项目版本存成本机 Markdown 与索引。AI 遇到具体 API、配置或迁移问题时，直接查询本地原文并在回答中附带来源 URL。

## 核心作用

- **多来源本地收录**：自动识别公开文档站点、GitHub 仓库和 OpenAPI 规范，按分类与版本保存为本地 Markdown。
- **Skill + CLI 驱动 AI**：提供 `use-loci` Skill 与 JSON 输出命令，支持全文检索、可选本机向量混合检索和命中小节直读。
- **本机 Web UI 查看与管理**：与 CLI 共用同一份本地 SQLite 数据，方便在浏览器中直观查看文档库、抓取状态和 Agent 接入情况。

## 快速上手

### 安装

需要 **Node.js >= 22.16**。全局安装 `@boses/cli` 即可获得 `loci` 命令、内置 Skill 与本机 Web UI：

```bash
npm install -g @boses/cli
loci --version
```

### 接入 AI

支持 `codex`、`cursor`、`vscode`、`claude-code`、`antigravity` 和 `pi`。推荐执行一键全局接入，同步全局 `use-loci` Skill 与受管规则区块：

```bash
# 交互选择客户端，或直接指定客户端名称
loci setup
loci setup codex

# 查看接入状态或移除接入
loci setup status
loci setup remove codex
```

如果只想安装 Skill、不写入全局规则，可用 `loci skills` 管理项目级或全局目录：

```bash
loci skills add use-loci
loci skills add use-loci --agent cursor --global
```

### 让 AI 使用

接入后直接向 AI 提问与项目依赖相关的问题即可，也可以显式提及 `use-loci` Skill。AI 会根据项目依赖版本自动找库、检索并读取原文，缺库或过时时再按需收录和刷新。

按需开启的可选能力：

```bash
# 安装本机向量模型（minilm 或 bge-m3），启用关键词与语义混合检索
loci model install minilm

# 需要抓取纯前端渲染站点时，安装受管无头浏览器
loci browser install
```

### 打开 Web UI 查看

运行以下命令在本机浏览器打开管理界面（默认地址 `http://127.0.0.1:4520`，加 `--no-open` 可仅启动服务）：

```bash
loci ui
```

可以在界面中直观完成以下查看与维护：

- 按分类和版本浏览文档库、目录树与 Markdown 正文，按需手动编辑内容或小节。
- 查看抓取任务的实时进度、终态与失败页面明细。
- 检查各 AI 客户端的接入状态，一键同步或移除。
- 管理本机向量模型、受管浏览器、域名并发策略及 ZIP 备份导入导出。

## 延伸阅读与协议

- 命令速查：[`.agents/skills/use-loci/references/cli.md`](./.agents/skills/use-loci/references/cli.md)（完整参数可运行 `loci --help` 或 `loci <command> --help`）
- 产品与设计说明：[`docs/PRD.md`](./docs/PRD.md)
- 许可证：[MIT](./LICENSE)
