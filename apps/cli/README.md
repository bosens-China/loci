![Loci](https://raw.githubusercontent.com/bosens-China/loci/master/assets/banner.jpg)

# Loci CLI (`@boses/cli`)

[![npm version](https://img.shields.io/npm/v/@boses/cli)](https://www.npmjs.com/package/@boses/cli)
[![Node.js >= 22.16](https://img.shields.io/badge/node-%3E%3D22.16-brightgreen)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/bosens-China/loci/blob/master/LICENSE)

面向 AI Agent 的本地优先技术文档知识库。Loci 把公开文档、GitHub 仓库和 OpenAPI 规范按版本存为本地 Markdown 与索引。通过 **Skill + CLI** 让 AI 直接查原文并附带出处，同时自带本机 **Web UI** 方便随时查看。

## 安装与 AI 接入

需要 **Node.js >= 22.16**，全局安装后即可接入 `codex`、`claude`、`cursor`、`antigravity` 和 `pi`：

```bash
npm install -g @boses/cli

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

接入后直接向 AI 提问即可，AI 会按项目依赖版本自动检索本地原文；缺库时先探测站点或 GitHub 仓库的目录结构并按需收录，无需手动安装浏览器或调节爬虫参数。

## 本机 Web UI

```bash
loci ui
```

默认监听 `http://127.0.0.1:4520`，聚焦文档库浏览、全文检索、Markdown 阅读与轻量整理，同时可查看抓取进度、模型状态与各客户端的接入状态。更多命令参数运行 `loci --help` 查看。

## 链接与协议

- 项目主页：[GitHub 仓库](https://github.com/bosens-China/loci)
- 问题反馈：[GitHub Issues](https://github.com/bosens-China/loci/issues)
- 开源协议：[MIT](https://github.com/bosens-China/loci/blob/master/LICENSE)
