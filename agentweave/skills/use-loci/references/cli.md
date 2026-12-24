# Loci CLI 命令参考

所有面向 Agent 的调用优先追加 `--json`，只向 stdout 输出 JSON。完整参数以 `loci <命令> --help` 为准。

`<lib>` 可填完整 ID、唯一短 ID 或库名称（精确匹配优先，未命中时支持大小写不敏感唯一兜底）；同名多版本库用 `名称@版本` 或 `短ID@版本` 定位（如 `React@v19`），存在歧义时使用完整 ID。

## 查库与定位

```bash
loci list --json
loci list --query react --category 前端 --version v19 --json
loci list <lib> --json
loci category --json
loci tree <lib> --parent /guide --depth 2 --json
loci tree <lib> --query router navigation --all --json
```

## 搜索与阅读

```bash
loci search "router navigation" --library <lib> --content --json
loci search "router navigation" --library <lib> --content --offset <nextOffset> --page-token <nextPageToken> --json
loci search router navigation --library <lib> --path-prefix /guide --tree --json
loci read <targets...> --library <lib> --json
loci read <doc> --library <lib> --section <sectionId> --offset <n> --max-chars 4000 --json
```

- `search` 默认用 SQLite FTS5 全文检索，已安装并建好索引的本机向量模型会自动参与混合检索。
- `--content` 返回按库、文档和小节去重后的完整 Markdown 与原文 `url`；若后台更新改变了排序，从第一页重查。
- `read` 的 `<targets...>` 支持文档 ID、唯一短 ID 或以 `/` 开头的文件/子树路径，回答时引用返回的 `url`。

## 探测、抓取、更新与配置

```bash
# 阶段一：探测站点概览（自动识别 GitHub、llms.txt、Sitemap、普通网页、OpenAPI）
loci inspect https://github.com/owner/repo/tree/main/docs --json
loci inspect https://zod.dev --json
loci inspect https://fastapi.tiangolo.com/ --json
loci inspect https://nodejs.org/api/ --json
loci inspect "http://host:18080/doc.html#/all/订单管理/OrderController_delete" --json

# 展开候选条目清单（支持关键词与白名单预览分页）
loci inspect https://eslint.org/docs/latest/ --items --query rules --limit 50 --json
loci inspect http://host:18080/doc.html --select /all/订单管理 --items --offset 0 --limit 50 --json

# 阶段二：声明式白名单筛选收录（可重复 --select，或 --select-file 批量传入）
loci fetch https://github.com/owner/repo/tree/main/docs --category 前端 --version v1 --json
loci fetch https://zod.dev --select /basics --category 前端 --version latest --wait --json
loci fetch https://nodejs.org/api/ --select /api/fs.html --category 运行时 --version latest --json
loci fetch http://host:18080/doc.html --select 订单管理 --category 后端 --version v1 --json
loci fetch http://host:18080/doc.html --select /all/订单管理/OrderController_delete.md --wait --json
loci fetch https://vuejs.org --exclude /style-guide --exclude /about --category 前端 --version latest --wait --json
loci fetch https://example.org/docs --select-file ./paths.txt --category 前端 --version v1 --json

# 精确抓取已知页面或 OpenAPI hash 深链（--to 可补抓到已有库）
loci fetch https://sqlite.org/fts5.html --pages --wait --json
loci fetch https://example.org/docs/guide.html --pages --to <lib> --json
loci fetch "http://host:18080/doc.html#/all/订单管理/OrderController_delete" --pages --wait --json

# 更新、状态、取消与配置编辑
loci update <lib> --json
loci update <lib> --select 新模块 --yes --json
loci update <lib> --clear-select --json
loci update <lib> --clear-exclude --json
loci update <lib> --pages https://example.org/docs/guide.html --json
loci status <lib> --json
loci status --json
loci cancel <lib> --json
loci edit <lib> --name "新名称" --category 前端 --version v2 --json
loci edit <lib> --select 订单管理 --yes --json
loci edit <lib> --exclude /style-guide --exclude /about --yes --json
loci edit <lib> --clear-exclude --json
```

- 推荐两阶段工作流：先 `loci inspect <url> --json` 查看 `title`、`description`、`version`、`discovery`、`urlHint`、`pathGroups` 与 `openApi`（需要细粒度条目时加 `--items`），再用 `--select` / `--select-file` 白名单筛选后执行 `loci fetch`。
- 网页子路径 URL（如 `https://nodejs.org/api/`、`https://eslint.org/docs/latest/`）与 GitHub `/tree/<ref>/<subpath>` 会自动收敛收录子路径；若根 `llms.txt` / `/sitemap.xml` 在该子路径下命中为 0，会自动回退探测子路径及 `robots.txt` Sitemap，再回退为普通页面发现。
- `--select` 可重复传入可读中文路径、OpenAPI Tag 或具体条目（无需百分号编码），也可用 `--select-file <path>` 按行读取（传 `-` 从 stdin 读取，忽略空行与 `#` 注释）；`--clear-select` 清空已保存的白名单并恢复全量收录。
- OpenAPI 筛选会自动追踪直接及递归 `$ref` 引用的数据模型并一并收录；传入 Knife4j/Swagger hash 深链时，探测会返回 `urlHint`，`--pages` 会直接命中对应接口与依赖模型。
- 未传 `--name` 时，`fetch` 自动使用提取到的真实标题（如 OpenAPI `info.title`、`llms.txt` / 网页标题）作为默认库名，避免纯 IP 站生成无意义名称。
- `--exclude <路径或正则>` 保留作为补充排除手段，支持可重复传入直观路径（如 `--exclude /style-guide --exclude /about`、`--exclude /style-guide.md`，按边界匹配）或原始正则，同时匹配解码后的可读路径与原始路径（且不会误删 OpenAPI 存活接口引用的模型）；`--clear-exclude` 清空已保存的排除规则。
- OpenAPI 或中小规模站点（如 `estimatedPages <= 200`）推荐直接加 `--wait --json` 一步到位，避免多轮 `status` 轮询；大型站点使用默认异步返回并轮询 `status` 至终态（`completed`、`completed_with_errors`、`failed`、`cancelled`）。`--wait --json` 返回最新 `name` 且不向 stderr 输出进度噪音，人类终端模式会解码 OpenAPI hash 路径并展示可读标题。
- `fetch` 自动识别公开 GitHub 仓库、`llms.txt`（默认过滤 `llms-full.txt` 等整站转储）、OpenAPI / Swagger、Sitemap 与普通站点；优先 HTTP 抓取，遇到动态渲染页面自动按需准备无头浏览器，并自动处理限流退避与重试。
- 异步抓取时轮询 `status` 至终态（`completed`、`completed_with_errors`、`failed`、`cancelled`），从 `error` 与 `failures` 查看失败详情。
- `edit` 仅修改名称、分类、版本、来源 URL 与收录筛选（`--select`、`--clear-select`、`--exclude`、`--clear-exclude`），不触发抓取；变更白名单或修改排除规则可能立即裁剪已有正文，非交互调用在获得授权后传 `--yes`。

## 编辑与删除（按用户要求执行）

```bash
loci doc create <lib> --title "标题" --path /notes/demo --file ./demo.md --json
loci doc update <doc> --library <lib> --file ./demo.md --yes --json
loci doc sections <doc> --library <lib> --json
loci doc section <doc> --library <lib> --action add --heading "小节" --level 2 --content "正文" --operation-id op-1 --json
loci doc section <doc> --library <lib> --action update --section <id> --content "正文" --yes --json
loci doc section <doc> --library <lib> --action delete --section <id> --yes --json
loci delete <lib> --doc <targets...> --yes --json
loci delete <lib...> --yes --json
```

- `doc update`、`doc sections` 与 `doc section` 的 `<doc>` 支持文档 ID、唯一短 ID 或以 `/` 开头的单篇精确文档路径（重名时配合 `--library`）；小节结构变更后须重新运行 `loci doc sections` 获取最新小节 ID，安全重试沿用同一个 `--operation-id`。
- `delete` 支持一次删除一个或多个文档库；指定 `--doc` 时仅允许单个文档库。

## Agent 接入

```bash
loci setup [clients...] --json
loci setup --all --json
loci setup status [client] --json
loci setup remove [clients...] --yes --json
loci setup remove --all --yes --json
```

- 支持的客户端：`codex`、`claude`、`cursor`、`antigravity`、`pi`；无参数在交互终端提供多选菜单。

## 备份、模型与设置

```bash
loci data export ./backup.zip --category 前端 --json
loci data import ./backup.zip --yes --json
loci data clear-documents --yes --json
loci data clear-sources --yes --json
loci model list --json
loci model install minilm bge-m3
loci config list --json
loci config set theme dark
```

- `model install` 支持一次指定一个或多个模型，无参数在交互终端提供受支持模型的多选菜单。

- `data import` 默认合并导入；仅在用户明确要求全量替换时加 `--replace-all --yes`。
- 环境变量 `LOCI_DATA_DIR` 与 `LOCI_CACHE_DIR` 可覆盖数据与缓存目录。
