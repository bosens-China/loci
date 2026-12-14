![Loci](./assets/banner.jpg)

# Loci

[![npm version](https://img.shields.io/npm/v/@boses/cli)](https://www.npmjs.com/package/@boses/cli)
[![Node.js >= 22.16](https://img.shields.io/badge/node-%3E%3D22.16-brightgreen)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)

面向 AI Agent 的本地优先技术文档知识库。

AI 写代码时常依赖旧记忆，容易用错依赖版本或编造参数。Loci 把公开文档、GitHub 仓库和 OpenAPI 规范按版本存为本地 Markdown 与索引。通过 **Skill + CLI** 让 AI 直接查原文并附带出处，同时自带本机 **Web UI** 方便随时查看。

## AI 接入

### 1. 安装 CLI

需要 **Node.js >= 22.16**，全局安装 `@boses/cli` 即可获得 `loci` 命令、内置 `use-loci` Skill 与本机 Web UI：

```bash
npm install -g @boses/cli
```

### 2. 接入编码助手

支持 `codex`、`cursor`、`vscode`、`claude-code`、`antigravity` 和 `pi`。

**方式一：一键全局接入（推荐）**，同步全局 `use-loci` Skill 与规则区块：

```bash
# 交互选择客户端，或直接指定客户端名称
loci setup
loci setup codex

# 查看接入状态或移除接入
loci setup status
loci setup remove codex
```

**方式二：仅安装 Skill**，不写入全局规则：

```bash
loci skills add use-loci
loci skills add use-loci --agent cursor --global
```

### 3. 开始使用

接入后直接向 AI 提问与当前项目依赖相关的问题即可，也可以显式提及 `use-loci` Skill。AI 会按项目依赖版本自动找库、检索原文并在缺库时收录，无需手动操作命令。

## 本机 Web UI

运行以下命令在浏览器中打开本地界面（默认 `http://127.0.0.1:4520`），方便查看已收录的文档库、原文内容、抓取进度与各客户端的接入状态：

```bash
loci ui
```

更多命令参数可随时运行 `loci --help` 查看。

## 反馈与协议

- 问题反馈：[GitHub Issues](https://github.com/bosens-China/loci/issues)
- 开源协议：[MIT](./LICENSE)
