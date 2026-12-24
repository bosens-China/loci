---
name: use-loci
description: 用本地 loci CLI 查阅与项目版本匹配的 API、配置、SDK 和迁移文档。
---

# 使用 Loci 查阅技术文档

具体 API、配置和迁移问题优先查本地文档。报错排查、Issue、博客等需求直接搜索。本地 CLI 不可用或证据不足时，查官方网页。

1. 从项目清单或锁文件确认依赖版本，用 `loci list --json` 选库并记录 `id`。
2. 用 `loci search <查询> --library <lib> --content --json` 读取去重后的完整命中小节。续页时沿用查询，将 `nextOffset` 和 `nextPageToken` 分别传给 `--offset` 和 `--page-token`。如果结果顺序已更新，从第一页重新查。旧版 CLI 或需要精确读取时，先用 `loci search ... --json` 定位，再用 `loci read <目标> --library <lib> --section <sectionId> --json` 读取。回答时引用结果中的 `url`。
3. 缺库时核实官方 URL，采用两阶段采集流程：
   - **第一阶段（感知与分析）**：先运行 `loci inspect <url> --json` 获取真实 `title`、`description`、`version`、`discovery`、`urlHint`、规模估计及可读分组 / OpenAPI Tag 清单。网页子路径 URL（如 `https://nodejs.org/api/`、`https://eslint.org/docs/latest/`）和 GitHub `/tree/<ref>/<subpath>` 会自动收敛到对应子路径；查看具体页面或接口条目时追加 `--items`（配合 `--query <kw>`、`--select <路径或Tag>`、`--offset`、`--limit`）。
   - **第二阶段（声明式白名单筛选收录）**：由你根据需求筛选出可读路径或 Tag，再运行 `loci fetch <url>` 显式传入一个或多个 `--select <路径或Tag>`（批量清单用 `--select-file <文件>` 或 `--select-file -` 读 stdin），以及 `--category` 和 `--version`；补充排除可重复传 `--exclude <路径或正则>`（如 `--exclude /style-guide --exclude /about`），清空用 `--clear-exclude`。OpenAPI 筛选会自动保留递归 `$ref` 引用的数据模型。不传 `--name` 时自动使用提取到的真实标题作为库名，`--wait --json` 会返回最新 `name` 且保持 stderr 静默。
   - 若只需抓取少量已知页面或 Knife4j/Swagger hash 深链，直接传 `--pages`（OpenAPI hash 深链会自动命中对应接口与依赖模型）。已有库过时用 `loci update <lib>`。并发、限流退避与动态页面无头浏览器均由系统自动处理，无需手动配置或预装浏览器。
4. OpenAPI 或中小规模站点（如 `estimatedPages <= 200`）推荐直接加 `--wait --json` 一步完成，避免多轮 `status` 轮询；大型站点再异步抓取并轮询 `loci status <lib> --json` 至终态，检查 `error` 和 `failures`，再回到查询。

管理操作按用户明确要求执行。删除、覆盖、缩小收录范围或安装检索模型前需获得授权。已获授权的非交互操作按命令要求使用 `--yes`。

参数和示例按需查阅 [CLI 命令参考](./references/cli.md)，完整选项用 `loci <命令> --help`。
