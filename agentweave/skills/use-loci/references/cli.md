# Loci CLI 命令参考

所有面向 Agent 的调用优先追加 `--json`，只向 stdout 输出 JSON。完整参数以 `loci <命令> --help` 为准。

`<lib>` 可填完整 ID、唯一短 ID 或库名称；同名多版本库用 `名称@版本` 或 `短ID@版本` 定位（如 `React@v19`），存在歧义时使用完整 ID。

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

## 抓取、更新与配置

```bash
loci fetch https://example.org/docs --inspect --json
loci fetch https://github.com/owner/repo --inspect --json
loci fetch https://example.org/docs --scope /docs --exclude "^/docs/blog/" --category 前端 --version v1 --json
loci fetch https://github.com/owner/repo --scope /docs --category 前端 --version v1 --json
loci fetch https://example.org/docs/guide.html --pages --to <lib> --json
loci update <lib> --json
loci update <lib> --pages https://example.org/docs/guide.html --json
loci status <lib> --json
loci status --json
loci cancel <lib> --json
loci edit <lib> --name "新名称" --category 前端 --version v2 --scope /docs --json
```

- 抓取陌生站点、多目录或多语言文档站、大型 GitHub 仓库前，先执行 `loci fetch <url> --inspect --json` 查看 `estimatedPages`、`estimateKind`、`scopePath` 和 `pathGroups`，再显式指定 `--scope`、`--exclude`、`--category` 与 `--version`。
- `--scope` 同时支持网页路径前缀与 GitHub 仓库子目录；`fetch` 与 `update` 默认异步返回，需前台等待并查看进度时加 `--wait`。
- `fetch` 自动识别公开 GitHub 仓库、`llms.txt`、OpenAPI / Swagger、Sitemap 与普通站点；优先 HTTP 抓取，遇到动态渲染页面自动按需准备无头浏览器，并自动处理限流退避与重试。
- 轮询 `status` 至终态（`completed`、`completed_with_errors`、`failed`、`cancelled`），从 `error` 与 `failures` 查看失败详情。
- `edit` 仅修改名称、分类、版本、来源 URL 与收录范围（`--scope`、`--exclude`），不触发抓取；收窄范围或修改排除规则可能立即裁剪已有正文，非交互调用在获得授权后传 `--yes`。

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
