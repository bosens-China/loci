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

支持 `codex`、`claude`、`cursor`、`antigravity` 和 `pi`。

运行 `loci setup` 即可同步全局 `use-loci` Skill 与规则：

```bash
# 交互多选客户端、一次指定多个客户端，或一键同步全部已检测到的客户端
loci setup
loci setup --all
loci setup codex cursor

# 查看接入状态，或交互多选 / 批量移除接入
loci setup status
loci setup remove
loci setup remove codex
loci setup remove --all
```

Loci 的 AI 接入采用 [AgentWeave](https://github.com/bosens-China/AgentWeave) 插件格式打包。如果你本机已在使用 AgentWeave，也可以直接通过 `npx @agentweave/install bosens-China/loci --all` 或 `agentweave` 安装和管理。

### 3. 开始使用

接入后直接向 AI 提问与当前项目依赖相关的问题即可，也可以显式提及 `use-loci` Skill。AI 会按项目依赖版本自动找库、检索原文；缺库时先探测文档站点或 GitHub 仓库的目录分布并按需收录，无需手动安装浏览器或调节爬虫参数。

## 本机 Web UI

运行以下命令在浏览器中打开本地阅读界面（默认 `http://127.0.0.1:4520`），聚焦文档库浏览、全文检索、Markdown 阅读与轻量整理，同时可查看抓取进度、模型状态与各客户端的接入状态：

```bash
loci ui
```

更多命令参数可随时运行 `loci --help` 查看。

## 反馈与协议

- 问题反馈：[GitHub Issues](https://github.com/bosens-China/loci/issues)
- 开源协议：[MIT](./LICENSE)
