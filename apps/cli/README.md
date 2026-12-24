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

接入后直接向 AI 提问即可，AI 会按项目依赖版本自动检索本地原文；缺库时采用两阶段工作流——自动识别 GitHub 仓库、`llms.txt`、Sitemap、普通网页与 OpenAPI/Swagger（含网页子路径 URL 自动收敛），先 `loci inspect <url>` 探测站点标题、分组、OpenAPI Tag 或候选条目，再用声明式 `--select` 白名单或可重复 `--exclude <路径或正则>`（`--clear-exclude` 清空）执行 `loci fetch` 按需收录；OpenAPI 或中小规模站点（`estimatedPages <= 200`）推荐直接加 `--wait --json` 一步完成，大型站点再异步轮询 `status`（无需手写编码正则、手动安装浏览器或调节爬虫参数）。

## 常用命令速览

```bash
# 阶段一：探测站点概览或展开候选条目（支持 GitHub/llms.txt/Sitemap/网页子路径/OpenAPI）
loci inspect https://github.com/owner/repo/tree/main/docs --json
loci inspect https://nodejs.org/api/ --json
loci inspect <url> --items --query <kw> --limit 50 --json

# 阶段二：声明式白名单筛选或可重复路径排除（OpenAPI 自动保留递归 $ref 模型；中小站点推荐 --wait --json）
loci fetch https://zod.dev --select /basics --category 前端 --version latest --wait --json
loci fetch https://vuejs.org --exclude /style-guide --exclude /about --category 前端 --version latest --wait --json
loci fetch <url> --select <路径或Tag> --category <分类> --version <版本> --json
loci fetch <url> --select-file ./paths.txt --json

# 精确抓取指定页面或 OpenAPI hash 深链
loci fetch https://sqlite.org/fts5.html --pages --wait --json

# 检索、阅读与更新
loci list --json
loci search <query> --library <lib> --content --json
loci read <target> --library <lib> --json
loci update <lib> --clear-exclude --json
```

## 本机 Web UI

```bash
loci ui
```

默认监听 `http://127.0.0.1:4520`，作为纯**查看与修订**工作台，聚焦文档库浏览、全文检索、Markdown 阅读、正文与小节编辑及库信息修改；文档来源的发现、筛选与新增抓取统一由 CLI / AI Agent 完成。更多命令参数运行 `loci --help` 查看。

## 链接与协议

- 项目主页：[GitHub 仓库](https://github.com/bosens-China/loci)
- 问题反馈：[GitHub Issues](https://github.com/bosens-China/loci/issues)
- 开源协议：[MIT](https://github.com/bosens-China/loci/blob/master/LICENSE)
