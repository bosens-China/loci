# Loci 产品 PRD

## 产品与数据边界

Loci 为开发者和 Agent 保存可在本机复查的技术文档。用户从任意公开文档页或公开 GitHub 仓库开始收录，得到含来源 URL 的 Markdown，在离线时仍可浏览、检索和编辑。采集范围为无需登录即可读取的内容。产品不提供登录态、验证码处理、原始 HTML 归档或历史版本检索。

CLI 是 npm 分发入口，包含本机 Web UI 和内置 AgentWeave 插件（含 `use-loci` Skill 与全局规则）。CLI 直接调用本地 Runtime，Web UI 经回环 HTTP 调用同一 Runtime。两者共享 SQLite 文档库、FTS5 索引、库级锁和设置。Agent 使用用户环境中的 CLI 与 JSON 输出。用户数据保存在本机。参见 [项目说明](../README.md) 和 [本机 HTTP 契约](../packages/runtime/HTTP_API.md)。

## 抓取执行与状态

- `loci fetch` 和 `loci update` 默认按库启动或复用抓取，运行记录可查后返回。每个后台进程在抓取结束时退出。`--wait` 在前台等待，进度写入 stderr。用 `loci cancel <lib>` 可单独取消某个库。`loci ui` 默认监听 `127.0.0.1:4520`，打印地址并打开浏览器。可选择其他端口或跳过打开浏览器。关闭浏览器标签页后终端仍可运行；终止 UI 进程会关闭 HTTP 并取消它负责的抓取。回环接口检查 Host，并验证浏览器写请求的 Origin。
- 同库同类型、同目标的后台抓取复用在途工作。其他后台抓取请求在库被占用期间得到明确冲突，可在当前任务结束后重试。库锁协调精确页面抓取、整库更新和内容修改；不同库可独立运行。SQLite 保存最近进度、当前 URL、计数、起止时间和失败原因，其他 CLI 或 UI 进程可读取。持有者异常退出时，查询会将中断的运行收口为失败。用户可重新发起更新。
- 抓取重试采用带抖动的指数退避并尊重 `Retry-After`；当队列遭遇 `429` 或连续 `503` 时自动激活队列级自适应降速，无需人工配置域名策略或批次间隔。
- 完全成功、部分成功、失败和取消分别可见。普通整库抓取在提交时更新正文、索引、来源解析结果与运行记录。全部失败或在提交前取消时保留旧正文；部分失败仍可读取成功提交的内容。正常网页更新会处理明确的 404/410 和已确认的重复 URL，临时网络失败保留旧正文。
- `loci upgrade` 检查 npm 上的 CLI 版本；`loci update <lib>` 刷新文档库。交互终端与 Web 可利用缓存提示可用的新版本。共享缓存的 CLI 和 Web 复用同一次在途检查，Web 在检查完成后刷新提示。

## 文档来源与收录范围

- 网页库按规范化 hostname 和收录路径识别（非根普通网页 URL 自动推导子目录范围，排除 `doc.html` / `swagger-ui` 等 OpenAPI 入口页）；公开 GitHub 仓库在根路径 `/` 时按 `github:owner/repo` 识别，指定非根子目录时按 `github:owner/repo:<scopePath>` 区分身份（输入 `/tree/<ref>/<subpath>` 或 `/blob/<ref>/<subpath>` 时自动推导子目录范围）。同一来源与版本复用已有库，其他版本独立保存。新库默认使用 `未分类` 和 `latest`，更新已有库只修改显式指定的分类和版本。建库未显式指定 `--name` 时，先按域名或完整 IPv4/IPv6 主机名占位，首次抓取解析出真实页面、仓库或 OpenAPI 标题后自动回填并做轻量噪音清洗（去除重复段、通用首页前缀与过长副标题）；显式传入或手工修改过的名称在后续刷新中不会被覆写。CLI 查询与定位库名支持大小写不敏感唯一兜底，`--wait --json` 结果返回最新 `name` 且静默 stderr 进度。
- Loci 不内置 LLM，所有语义理解、命名、分类与范围筛选决策由调用 Loci 的宿主 Agent 完成。采集筛选以声明式可读白名单 `includePaths`（CLI `--select` / `--select-file` / `--clear-select`）为主，支持中文逻辑路径、OpenAPI Tag（含省略单分组前缀的路径写法）及具体条目，并持久化到 SQLite 供后续 `loci update` 和 Web 一键刷新沿用；排除规则（可重复 `--exclude <路径或正则>` 与 `--clear-exclude`）作为补充手段保留，普通 `/` 路径自动转为精确文件或目录边界正则，兼容原始正则及解码后可读路径与原始路径匹配。切换来源身份、缩小收录范围、新增/收窄白名单或增加排除规则可能在保存时一并清除旧非手工正文、索引或指定页面目标。
- 公开 GitHub 仓库读取默认分支、名称、描述和提交 SHA，按提交 ZIP 采集收录路径与白名单内的 Markdown/MDX（尊重排除规则），保留相对目录，文档标题优先提取 frontmatter `title` 或首个 H1（缺失回退文件名）。Markdown 的相对文档链接和图片指向对应提交，MDX 保留源文。SHA 未变时可跳过下载，变更子目录范围或白名单时重置提交记录并清理超范围文档，完整成功的快照原子替换旧文档。ZIP 与 Markdown 展开总量受内置安全上限保护，条目路径及展开大小在读取时校验。
- 普通站点优先使用有效的同站 `llms.txt` 清单（默认过滤 `llms-full.txt` / `llms-small.txt` / `llms-ctx.txt` 等整站聚合转储；根清单在推导子路径下零命中时回退探测子路径 `llms.txt`）。对有特征的接口文档入口尝试 OpenAPI 3 或 Swagger 2 JSON，使用实际规范 URL 生成概览、按 Tag 组织的接口和共享模型；OpenAPI 入口页（如 `/doc.html`）不会因 `scopePath` 或 `includePaths` 报错「起始页面不在收录范围内」。按白名单或排除规则筛选接口时，自动追踪存活接口直接及递归 `$ref` 引用的 `components.schemas` / `definitions`（依赖闭包）一并收录，既不遗漏也不混入无关模型。输入 Knife4j/Swagger/Loci hash 深链（如 `#/all/<tag>/<operationId>`）时，精确抓取（`--pages`）直接映射到对应 OpenAPI 条目及依赖闭包，增量写入且保留既有文档和手工文档，进度按实际写入篇数统计。GitHub/GitLab Pages 静态域名在检查清单后直接进入网页流程。
- 普通网页优先按有效 Sitemap 发现（根 `/sitemap.xml` 在推导子路径下零命中时回退子路径 `sitemap.xml` 与 `robots.txt` 的 `Sitemap:` 指令），无法使用时按页面链接扩展（`pages` 模式存在白名单时仅跟踪白名单或其严格祖先目录前缀以防全站失控爬取）。发现受 hostname、路径、白名单、排除规则、SSRF DNS/重定向校验和内置页数上限约束。URL 规范化去除 query 和 fragment（OpenAPI hash 深链除外）。普通网页默认采用 HTTP-First 策略：先通过 HTTP 抓取入口页，若已返回实质文档正文则直接走 HTTP 且不触发无头浏览器；仅在命中空壳 SPA、加载占位页或可由浏览器恢复的失败时按需启用无头浏览器渲染，并清理标题锚点、`Copy markdown` 按钮、`javascript:` 空链接、折叠 TOC 目录块及 VitePress 外飘语言标而不影响正文标题与代码块。有效的清单、规范和仓库快照直接走 HTTP。
- 只读两级发现命令 `loci inspect <url>` 同时支持普通网页、OpenAPI 与公开 GitHub 仓库：默认概览层返回确定性元信息（`title`、`description`、`version`）、`urlHint`（含 hash 深链匹配路径）、发现方式、规模估计与可读分组（OpenAPI 列出全量 Group/Tag 及接口数与模型数）；传 `--items`（配合 `--query`、`--select`、`--exclude`、`--offset`、`--limit`）展开候选条目清单，供宿主 Agent 自主筛选后再声明式收录。网页库中的显式页面可以越过收录路径，仍须同 hostname 且符合排除规则。整库更新可再次刷新这些页面。

## 查询、阅读与编辑

- 文档记录保留标题、来源 URL、Markdown、语言和抓取元数据。网页按 URL 路径组成树，仓库和 OpenAPI 文档按逻辑路径组成树。目录按父节点和深度展开。关键词筛选保留匹配分支及其祖先，并给出目录命中数和总数。
- 全文搜索可跨库或限定多个库和路径前缀。每组查询依次尝试全词、任一词及元数据子串匹配，多组结果合并去重。结果可返回文档 ID、小节、匹配段落或按库分组的目录树。
- 用户可通过 CLI（支持单模型、多模型或无参数交互多选）或本机 Web 分别安装 MiniLM 和 BGE-M3。模型按需下载，索引与推理在本机进行。普通搜索同时使用关键词和已具备索引的模型，覆盖各语言及标为 `und` 的文档。以库、文档和小节 ID 去重，同一篇文档的不同小节可以分别返回。各来源保留自己的顺序，任一模型失败时其他来源仍可返回结果。
- 按 JavaScript `.length` 判断 Markdown 是否需要切分。符合字符数和模型分词上限的短文整篇建立向量。长篇先按标题层级切分，仍超长时沿段落或句子继续切。每段以实际模型的分词长度确认输入上限，并可追溯文档、库版本和小节。原始 Markdown 完整保存。参见 [LangChain 的 Markdown 切分策略](https://docs.langchain.com/oss/python/integrations/splitters/markdown_header_metadata_splitter)。
- CLI 与 Web 共享模型安装和索引进度，同一模型的重复请求复用在途操作。正文更新后，失效索引在原写入事务中清除，后续搜索触发后台续建。
- 读取支持一个或多个文档 ID、唯一短 ID、文件路径及子树路径。目标按树序去重，支持按小节读取和按字符偏移续读。正文带可引用的原文 URL。
- 本地文档库支持创建和更新文档，以及按标题小节增删改；CLI 单文档编辑与小节查询支持文档 ID、唯一短 ID 及以 `/` 开头的精确单文档路径（兼容 `.md` 后缀互配，不匹配目录子树）。整库和指定页面抓取都保留手工文档的正文与索引。结构变更后须重新读取小节 ID。同一次小节修改可沿用操作 ID 和原始参数安全重试，包括请求携带文档版本时。删除支持单库指定文档/子树，或一次删除一个或多个文档库。正文修改与索引在事务中保持一致。
- Web UI 收敛为本机文档库的「查看 + 修订」工作台，不再提供新建文档库/添加来源表单、抓取规则配置或 `/sources` 路由。顶部精简导航栏释放全屏宽度给文档书架与 Markdown 阅读区，支持筛选、阅读、编辑正文及小节、手工新建/删除文档、单库/批量删除、极简「编辑信息」（仅名称/分类/版本，保存时保留已有白名单与采集配置）、版本切换以及对已有库的一键刷新/取消抓取与只读任务状态；空状态明确引导用户通过 AI Agent 或 `loci inspect` / `loci fetch` 采集文档。

## Agent、Skill 与全局规则

1. 使用 `loci list --json` 选择与项目版本匹配的库。
2. 用 `loci search <queries...> --library <lib> --content --json` 取得完整的命中小节。用 `nextOffset` 和 `nextPageToken` 读取剩余的唯一小节，结果排序变化时从第一页重新查询；只需定位时可使用普通搜索或目录树。
3. 用搜索返回的原文 URL 引用来源。需要单独核对某个小节时，用 `loci read <target> --section <sectionId> --json` 读取。
4. 缺库时核实官方 URL；面对陌生站点、多目录文档站、OpenAPI 接口站或大型 GitHub 仓库时，先运行 `loci inspect <url> --json`（必要时追加 `--items --query <kw>`）查看元信息、规模与可读分组/条目清单，再使用声明式白名单 `--select`（或 `--select-file`）、可重复 `--exclude <路径或正则>`、`--category` 和 `--version` 执行 `loci fetch`（省略 `--name` 时自动采用真实标题）；已有库过时时运行 `loci update <lib>`。已有同一授权可直接使用。
5. OpenAPI 或中小规模站点（如 `estimatedPages <= 200`）推荐直接加 `--wait --json` 一步到位，避免多轮 `status` 轮询；大型站点异步抓取并轮询 `loci status <lib> --json` 至终态，从 `error` 和 `failures` 查看具体原因，抓取完成后回到定位与阅读。省略库可查询所有有记录的库。
6. 用户要求时编辑文档或小节；删除、刻意覆盖、可能裁剪已有内容的配置修改须明确授权。只需版本亮点时可查官方发布说明，资料不足时可选用其他合适的文档来源。

`loci setup [clients...]`（含 `loci setup --all`、`loci setup status`、`loci setup remove [clients...] [--all]`，无参数在交互终端提供多选并默认勾选已检测可用客户端，无已接入项时移除命令直接友好返回）与 Web 的 Agent 接入页共用本地 Runtime 接入流程，底层通过 `@agentweave/install` 安装、检查和卸载随 CLI 打包的 AgentWeave 插件（`loci`），并在同一目标上保持单飞与跨进程锁保护。CLI 终端文本默认输出人类可读中文状态与摘要，`--json` 保持稳定机器结构与原始状态枚举。

受支持客户端为 AgentWeave 的 5 个目标平台：`codex`、`claude`、`cursor`、`antigravity` 和 `pi`。Cursor 与 Antigravity 直接安装原生插件包（含规则文件）；Codex、Claude Code 与 Pi 按平台协议安装 Skill 并维护托管规则区块，其中 Codex 与 Claude Code 需要对应本机 CLI 可用。Agent 接入完全通过 AgentWeave 标准插件包管理。

插件源码统一维护在 `agentweave/`（含 `plugin.json`、`rules/loci.md` 与 `skills/use-loci/`）及根目录 `agentweave.config.ts`，构建产物随 `@boses/cli` 分发，并在 GitHub Releases 附带 `agentweave-dist.tar.gz` 供 `npx @agentweave/install` 直接安装。Skill 保留查询流程和授权边界，命令参数与示例由 `agentweave/skills/use-loci/references/cli.md` 和各命令 `--help` 维护。

## 配置、浏览器与备份

- CLI（`loci config`）与 Web 设置页仅暴露用户偏好（主题 `theme`）、检索模型与数据备份清理，移除 `loci browser`、`loci config domain` 及爬虫机械旋钮，同时保持底层数据库与历史备份兼容。无头浏览器共用本机缓存并改为按需自动安装：进程内采用单飞复用、跨进程采用 `browser-management` 锁等待与双重检查，仅在下载成功且通过真实启动校验后原子写入就绪标记以防止读取半解压二进制，等待方可通过 `AbortSignal` 及时取消。`LOCI_DATA_DIR` 和 `LOCI_CACHE_DIR` 分别选择数据与缓存位置。
- 开发入口 `pnpm dev` 使用隔离数据、缓存与模拟用户目录，`pnpm dev:user` 使用真实用户文件。开发 Web 和 API 默认分别监听回环端口 12333 和 12334。
- 导出生成包含索引与分域 JSON 的 ZIP。导出可选择全部、分类或文档库。导入前校验文件路径、大小、SHA-256、记录数与引用，在维护锁和单个事务中匹配旧库，先删除再恢复全部关联内容，保留其他库。匹配键为库 ID 或 `(source_identity, version)`。全量替换清空所有本地库；完整备份兼容恢复设置与历史域名策略。机器本地的客户端插件接入状态由 AgentWeave 独立管理，不随文档备份导入导出。
- CLI 和 Web 提供两种清空范围，并复用同一维护锁及事务。仅清空文档保留文档库与收录目标，可重新抓取同一 GitHub 提交。清空全部库还清理抓取记录。两者保留分类和全局设置。确认前显示当前库数和文档数，CLI 可以用 `--yes` 明确授权非交互执行。
- 删除小节、覆盖正文、导入备份、批量移除接入和会裁剪已有内容的收录设置变更在交互入口确认；CLI 导出覆盖同名备份时也需要确认。交互默认取消；非交互终端及 `--json` 调用均要求已获授权时显式传入 `--yes`。
