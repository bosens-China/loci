![Loci](https://raw.githubusercontent.com/bosens-China/loci/master/assets/banner.jpg)

# Loci CLI (`@boses/cli`)

[![npm version](https://img.shields.io/npm/v/@boses/cli)](https://www.npmjs.com/package/@boses/cli)
[![Node.js >= 22.16](https://img.shields.io/badge/node-%3E%3D22.16-brightgreen)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/bosens-China/loci/blob/master/LICENSE)

面向 AI Agent 的本地优先技术文档知识库。Loci 把公开文档、GitHub 仓库和 OpenAPI 规范按版本存为本地 Markdown 与索引。通过 **Skill + CLI** 让 AI 直接查原文并附带出处，同时自带本机 **Web UI** 方便随时查看。

## 安装与 AI 接入

需要 **Node.js >= 22.16**，全局安装后即可接入 `codex`、`cursor`、`vscode`、`claude-code`、`antigravity` 和 `pi`：

```bash
npm install -g @boses/cli

# 一键同步全局 use-loci Skill 与规则（推荐，省略客户端可交互选择）
loci setup
loci setup codex

# 或仅安装 use-loci Skill，不写入全局规则
loci skills add use-loci
loci skills add use-loci --agent cursor --global
```

接入后直接向 AI 提问即可，AI 会按项目依赖版本自动检索本地原文并在缺库时收录。

## 本机 Web UI

```bash
loci ui
```

默认监听 `http://127.0.0.1:4520`，可在浏览器中查看已收录的文档库、原文内容、抓取进度与各客户端的接入状态。更多命令参数运行 `loci --help` 查看。

## 链接与协议

- 项目主页：[GitHub 仓库](https://github.com/bosens-China/loci)
- 问题反馈：[GitHub Issues](https://github.com/bosens-China/loci/issues)
- 开源协议：[MIT](https://github.com/bosens-China/loci/blob/master/LICENSE)
