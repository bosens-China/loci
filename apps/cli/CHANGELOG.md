# Changelog

## [3.4.0](https://github.com/bosens-China/loci/compare/cli-v3.3.0...cli-v3.4.0) (2026-12-26)


### Features

* **cli:** 重设计 Agent 优先的 inspect 与白名单抓取命令并隐藏 Windows 子进程窗口 ([68a8fde](https://github.com/bosens-China/loci/commit/68a8fde715eee739aa8ec30209fa0a65afbe98b1))


### Bug Fixes

* 适配 AgentWeave 1.x 的 Pi 路径与客户端检测 ([5311096](https://github.com/bosens-China/loci/commit/531109605795273dba3176f1bc1b04c225e1c661))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @loci/core bumped to 3.2.0
    * @loci/runtime bumped to 3.4.0
    * @loci/shared bumped to 3.3.0

## [3.3.0](https://github.com/bosens-China/loci/compare/cli-v3.2.1...cli-v3.3.0) (2026-12-17)


### Features

* **cli:** 支持交互式多选、路径文档定位与更清晰的中文终端输出 ([5cb06c7](https://github.com/bosens-China/loci/commit/5cb06c771629f6c375b979e932fea79132afb1d3))


### Bug Fixes

* **core:** 改用纯 JS 版 @mdream/js 避免 Windows 全局升级文件锁警告 ([a341d9b](https://github.com/bosens-China/loci/commit/a341d9bd67501708fa6eb043c4bb5bd519c4ac7f))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @loci/core bumped to 3.1.1
    * @loci/runtime bumped to 3.3.1

## [3.2.1](https://github.com/bosens-China/loci/compare/cli-v3.2.0...cli-v3.2.1) (2026-12-17)


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @loci/core bumped to 3.1.0
    * @loci/runtime bumped to 3.3.0
    * @loci/shared bumped to 3.2.0

## [3.2.0](https://github.com/bosens-China/loci/compare/cli-v3.1.0...cli-v3.2.0) (2026-12-14)


### Features

* **cli:** 新增 loci edit 命令以单独修改文档库配置 ([b5b6726](https://github.com/bosens-China/loci/commit/b5b6726004e487b6b33ca16c095402a6c2500fa7))
* **skills:** 内置 use-loci 的 CLI 命令参考并移除官网外链 ([7deb784](https://github.com/bosens-China/loci/commit/7deb784e224600c7a50cfd5a303c528c4ae840da))


### Bug Fixes

* **cli:** 加固 Agent 规则符号链接安全、CLI JSON 交互契约与打包配置 ([69725e1](https://github.com/bosens-China/loci/commit/69725e1329d2fd9dd345d678b36abe34e5b75707))
* **cli:** 按审校意见精简 doc 预校验并完善测试隔离 ([a90bc8f](https://github.com/bosens-China/loci/commit/a90bc8f4f542bdc5d397f4390aa197384081b418))
* **crawl:** harden crawl discovery, SSRF, redirects, locks, and concurrency ([c8dc7a2](https://github.com/bosens-China/loci/commit/c8dc7a25c94de8bef552983ad2aa5db9a20a499c))
* **crawl:** 修正批次间隔单位为毫秒并放行代理 Fake-IP 网段 ([ec5ebd0](https://github.com/bosens-China/loci/commit/ec5ebd0d4f70d89254ae433deebdedc6bfa0429b))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @loci/core bumped to 3.0.2
    * @loci/runtime bumped to 3.2.0
    * @loci/shared bumped to 3.1.1

## [3.1.0](https://github.com/bosens-China/loci/compare/cli-v3.0.0...cli-v3.1.0) (2026-11-27)


### Features

* **cli:** 支持按版本定位文档库 ([0729c73](https://github.com/bosens-China/loci/commit/0729c733952b6eff3860c13f06385033829138ad))
* **search:** 支持本机向量检索与文档小节复用 ([52bfdb0](https://github.com/bosens-China/loci/commit/52bfdb0b1206cfc4856ebf50084c00400464f350))
* **update:** 统一 CLI 和 Web 的版本检查 ([f2493ff](https://github.com/bosens-China/loci/commit/f2493ff356a90beb5cd508a3208259e9db6f055a))


### Bug Fixes

* **agent:** 一键迁移旧版接入配置 ([1bbc7c1](https://github.com/bosens-China/loci/commit/1bbc7c172a7fd3dc49a00a71c48fd036ab5fa73b))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @loci/core bumped to 3.0.1
    * @loci/runtime bumped to 3.1.0
    * @loci/shared bumped to 3.1.0

## [3.0.0](https://github.com/bosens-China/loci/compare/cli-v2.0.0...cli-v3.0.0) (2026-11-26)


### ⚠ BREAKING CHANGES

* 将 Loci 收敛为本地文档工作台

### Code Refactoring

* 将 Loci 收敛为本地文档工作台 ([9371713](https://github.com/bosens-China/loci/commit/9371713765069f7eb982fffa734f96ef8d40b8d0))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @loci/core bumped to 3.0.0
    * @loci/runtime bumped to 3.0.0
    * @loci/shared bumped to 3.0.0

## [2.0.0](https://github.com/bosens-China/loci/compare/cli-v1.20.1...cli-v2.0.0) (2026-10-11)


### ⚠ BREAKING CHANGES

* **crawl:** 使用 Crawlee 统一抓取并简化配置

### Bug Fixes

* **test:** 修复 Windows 测试隔离与资源清理 ([bbb1409](https://github.com/bosens-China/loci/commit/bbb1409a879582b26697adf0b07699cffa4053dd))


### Code Refactoring

* **crawl:** 使用 Crawlee 统一抓取并简化配置 ([b0d2659](https://github.com/bosens-China/loci/commit/b0d2659d158158c3f44ec9cdc981d2cdea7b1627))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @loci/core bumped to 2.0.0
    * @loci/runtime bumped to 2.0.0
    * @loci/shared bumped to 2.0.0

## [1.20.1](https://github.com/bosens-China/loci/compare/cli-v1.20.0...cli-v1.20.1) (2026-09-07)


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @loci/runtime bumped to 1.19.1

## [1.20.0](https://github.com/bosens-China/loci/compare/cli-v1.19.1...cli-v1.20.0) (2026-08-31)


### Features

* 优化任务中心与文档浏览体验 ([96b55c4](https://github.com/bosens-China/loci/commit/96b55c4811b0a80b525f9d50e37af9c17f31f2df))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @loci/core bumped to 1.16.0
    * @loci/runtime bumped to 1.19.0
    * @loci/shared bumped to 1.25.0

## [1.19.1](https://github.com/bosens-China/loci/compare/cli-v1.19.0...cli-v1.19.1) (2026-08-28)


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @loci/core bumped to 1.15.1
    * @loci/runtime bumped to 1.18.0
    * @loci/shared bumped to 1.24.0

## [1.19.0](https://github.com/bosens-China/loci/compare/cli-v1.18.0...cli-v1.19.0) (2026-08-28)


### Features

* 完善域名任务编排与文档管理 ([62e3e05](https://github.com/bosens-China/loci/commit/62e3e05fb06b4364908f8006ed6d0b56333752ec))
* 完善浏览器与 Server 抓取管理 ([4089e37](https://github.com/bosens-China/loci/commit/4089e37f2e60fdca5f08c03d8d622c179a04ffcd))
* 支持 Cursor 用户级全局规则 ([c84a9d6](https://github.com/bosens-China/loci/commit/c84a9d6f35dcaa3ed56529e6536c39b98b915e1b))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @loci/core bumped to 1.15.0
    * @loci/runtime bumped to 1.17.0
    * @loci/shared bumped to 1.23.0

## [1.18.0](https://github.com/bosens-China/loci/compare/cli-v1.17.0...cli-v1.18.0) (2026-08-26)


### Features

* 完善持久抓取任务与 Agent 审查流程 ([094f359](https://github.com/bosens-China/loci/commit/094f3594cd458c94fdc09eb6a3e7e4339fb6003d))
* 统一 CLI 命令与交互行为 ([58fa60f](https://github.com/bosens-China/loci/commit/58fa60fbc73f33109ae8daca61a42ac40003dc8f))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @loci/core bumped to 1.14.0
    * @loci/runtime bumped to 1.16.0
    * @loci/shared bumped to 1.22.0

## [1.17.0](https://github.com/bosens-China/loci/compare/cli-v1.16.1...cli-v1.17.0) (2026-08-25)


### Features

* 支持指定页面抓取 ([e0e96e6](https://github.com/bosens-China/loci/commit/e0e96e6d938fa66a31ee7a566402ae1e4accac46))
* 统一 Agent 全局接入 ([2b076d1](https://github.com/bosens-China/loci/commit/2b076d134ee3d8f48046aeb07aa0b05b53d64a8b))


### Bug Fixes

* 统一 Chromium headless shell 检查与启动 ([84db714](https://github.com/bosens-China/loci/commit/84db7142a5849b41687ff15c3de2351deb051700))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @loci/core bumped to 1.13.0
    * @loci/runtime bumped to 1.15.0
    * @loci/shared bumped to 1.21.0

## [1.16.1](https://github.com/bosens-China/loci/compare/cli-v1.16.0...cli-v1.16.1) (2026-08-22)


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @loci/core bumped to 1.12.2
    * @loci/runtime bumped to 1.14.0
    * @loci/shared bumped to 1.20.0

## [1.16.0](https://github.com/bosens-China/loci/compare/cli-v1.15.0...cli-v1.16.0) (2026-08-21)


### Features

* 增加 Web Server 管理与安全开发入口 ([0c15a2f](https://github.com/bosens-China/loci/commit/0c15a2ff10abff405f5ce556f27edea130c6f5b0))
* 统一本地运行时与 CLI 服务工作流 ([1d7a2a4](https://github.com/bosens-China/loci/commit/1d7a2a4f404bf6be8afc31a94e7856a35f8a3afe))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @loci/core bumped to 1.12.1
    * @loci/runtime bumped to 1.13.0
    * @loci/shared bumped to 1.19.0

## [1.15.0](https://github.com/bosens-China/loci/compare/cli-v1.14.0...cli-v1.15.0) (2026-08-20)


### Features

* 以 Web UI 重构本机运行时并优化 Agent 工作流 ([3fc934f](https://github.com/bosens-China/loci/commit/3fc934f953883b87caff0828c0b557e6e4d8e741))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @loci/core bumped to 1.12.0
    * @loci/runtime bumped to 1.12.0
    * @loci/shared bumped to 1.18.0

## [1.14.0](https://github.com/bosens-China/loci/compare/cli-v1.13.0...cli-v1.14.0) (2026-08-14)

### Features

- 优化 CLI 命令结构与交互 ([b947e58](https://github.com/bosens-China/loci/commit/b947e5820198671e506120b85fb4dc819ed1b057))

## [1.13.0](https://github.com/bosens-China/loci/compare/cli-v1.12.0...cli-v1.13.0) (2026-08-14)

### Features

- 支持通过 CLI 调用 Loci MCP 工具 ([7171bf4](https://github.com/bosens-China/loci/commit/7171bf42897c2f6ca8f97473bfa547257c77aeb4))
- 改进文档源抓取与路径过滤 ([7276659](https://github.com/bosens-China/loci/commit/7276659c0d041b0128b6499ed2adad3486156255))

### Dependencies

- The following workspace dependencies were updated
  - devDependencies
    - @loci/core bumped to 1.11.0
    - @loci/runtime bumped to 1.11.0
    - @loci/shared bumped to 1.17.0

## [1.12.0](https://github.com/bosens-China/loci/compare/cli-v1.11.1...cli-v1.12.0) (2026-08-13)

### Features

- 增强 Agent MCP 配置写入 ([f8e03c2](https://github.com/bosens-China/loci/commit/f8e03c24fed286a46d37ba132e875a1893b3dc65))
- 支持 CLI 与桌面管理 Skills ([e2f50ff](https://github.com/bosens-China/loci/commit/e2f50ff8ecd7138cf288edc0d585ee51c82ef68d))

### Dependencies

- The following workspace dependencies were updated
  - devDependencies
    - @loci/runtime bumped to 1.10.0
    - @loci/shared bumped to 1.16.0

## [1.11.1](https://github.com/bosens-China/loci/compare/cli-v1.11.0...cli-v1.11.1) (2026-08-10)

### Dependencies

- The following workspace dependencies were updated
  - devDependencies
    - @loci/runtime bumped to 1.9.0
    - @loci/shared bumped to 1.15.0

## [1.11.0](https://github.com/bosens-China/loci/compare/cli-v1.10.1...cli-v1.11.0) (2026-08-08)

### Features

- 优化 MCP 检索与建库契约 ([4be2413](https://github.com/bosens-China/loci/commit/4be241312d11a1a42cc0f6aa5aaafef17fad615b))

### Dependencies

- The following workspace dependencies were updated
  - devDependencies
    - @loci/core bumped to 1.10.0
    - @loci/runtime bumped to 1.8.0
    - @loci/shared bumped to 1.14.0

## [1.10.1](https://github.com/bosens-China/loci/compare/cli-v1.10.0...cli-v1.10.1) (2026-08-07)

### Dependencies

- The following workspace dependencies were updated
  - devDependencies
    - @loci/runtime bumped to 1.7.0
    - @loci/shared bumped to 1.13.0

## [1.10.0](https://github.com/bosens-China/loci/compare/cli-v1.9.1...cli-v1.10.0) (2026-08-07)

### Features

- 支持配置 Agent 全局规则 ([76af9f8](https://github.com/bosens-China/loci/commit/76af9f8067336fd331f83d449ebd3aac96f908a9))

### Dependencies

- The following workspace dependencies were updated
  - devDependencies
    - @loci/runtime bumped to 1.6.0
    - @loci/shared bumped to 1.12.0

## [1.9.1](https://github.com/bosens-China/loci/compare/cli-v1.9.0...cli-v1.9.1) (2026-08-07)

### Bug Fixes

- 修复 CLI 发布产物依赖打包 ([ffbc083](https://github.com/bosens-China/loci/commit/ffbc083033ce9965a5f2d26815c2fc9c82bbae28))

## [1.9.0](https://github.com/bosens-China/loci/compare/cli-v1.8.1...cli-v1.9.0) (2026-08-07)

### Features

- 扩展文档抓取与同步安全 ([5c8e83e](https://github.com/bosens-China/loci/commit/5c8e83e6fe6cd50306cac4f0218a0f884aa5ed4a))
- 统一 MCP 客户端配置 ([a13327b](https://github.com/bosens-China/loci/commit/a13327b47b271eec05f1bab8d192b6a940ff919d))

### Dependencies

- The following workspace dependencies were updated
  - devDependencies
    - @loci/core bumped to 1.9.0
    - @loci/runtime bumped to 1.5.0
    - @loci/shared bumped to 1.11.0

## [1.8.1](https://github.com/bosens-China/loci/compare/cli-v1.8.0...cli-v1.8.1) (2026-08-06)

### Dependencies

- The following workspace dependencies were updated
  - devDependencies
    - @loci/core bumped to 1.8.0
    - @loci/runtime bumped to 1.4.1
    - @loci/shared bumped to 1.10.1

## [1.8.0](https://github.com/bosens-China/loci/compare/cli-v1.7.0...cli-v1.8.0) (2026-08-06)

### Features

- 加固跨端同步与共享运行时 ([389db77](https://github.com/bosens-China/loci/commit/389db77ac0c6fb6bf230e8cd260ee6d709fa99e2))

### Dependencies

- The following workspace dependencies were updated
  - devDependencies
    - @loci/core bumped to 1.7.0
    - @loci/runtime bumped to 1.4.0
    - @loci/shared bumped to 1.10.0

## [1.7.0](https://github.com/bosens-China/loci/compare/cli-v1.6.1...cli-v1.7.0) (2026-08-05)

### Features

- 优化 CLI Admin 与共享设置交互 ([9f0fdb6](https://github.com/bosens-China/loci/commit/9f0fdb651e7c3fa0a6fcaa21043902e2b160057a))
- 优化 CLI 文档源与工具交互 ([baa5283](https://github.com/bosens-China/loci/commit/baa5283ac799d36544df999ffb3a9bdf057c14d9))
- 扩展 CLI 交互基础能力 ([bea06ed](https://github.com/bosens-China/loci/commit/bea06ed471d9316b6a181fd0b3ea20890a710a6b))

### Dependencies

- The following workspace dependencies were updated
  - devDependencies
    - @loci/core bumped to 1.6.0
    - @loci/runtime bumped to 1.3.2
    - @loci/shared bumped to 1.9.0

## [1.6.1](https://github.com/bosens-China/loci/compare/cli-v1.6.0...cli-v1.6.1) (2026-08-05)

### Dependencies

- The following workspace dependencies were updated
  - devDependencies
    - @loci/core bumped to 1.5.0
    - @loci/runtime bumped to 1.3.1
    - @loci/shared bumped to 1.8.1

## [1.6.0](https://github.com/bosens-China/loci/compare/cli-v1.5.0...cli-v1.6.0) (2026-08-05)

### Features

- 支持 CLI 自动安装无头浏览器 ([d37e6ad](https://github.com/bosens-China/loci/commit/d37e6ad0eda2279bbceb11f5eee0ba851e90c20a))
- 更新默认云端 Server 地址 ([495da96](https://github.com/bosens-China/loci/commit/495da96e465f264bbb93b126f313791a70e4762d))

### Dependencies

- The following workspace dependencies were updated
  - devDependencies
    - @loci/core bumped to 1.4.0
    - @loci/runtime bumped to 1.3.0
    - @loci/shared bumped to 1.8.0

## [1.5.0](https://github.com/bosens-China/loci/compare/cli-v1.4.1...cli-v1.5.0) (2026-08-04)

### Features

- 优化 CLI 文档源与 MCP 配置 ([65465bb](https://github.com/bosens-China/loci/commit/65465bbce669dbdd9bd3195367bddff8be64da8e))
- 完善抓取配置与任务控制 ([b76ee7a](https://github.com/bosens-China/loci/commit/b76ee7a117517757fabf9ae6a316948c555ab6d7))

### Bug Fixes

- 避免默认备份文件互相覆盖 ([1090f66](https://github.com/bosens-China/loci/commit/1090f66da799c7daa4f2108d4e5ee96a38672f70))

### Dependencies

- The following workspace dependencies were updated
  - devDependencies
    - @loci/core bumped to 1.3.0
    - @loci/runtime bumped to 1.2.0
    - @loci/shared bumped to 1.7.0

## [1.4.1](https://github.com/bosens-China/loci/compare/cli-v1.4.0...cli-v1.4.1) (2026-08-03)

### Dependencies

- The following workspace dependencies were updated
  - devDependencies
    - @loci/runtime bumped to 1.1.4
    - @loci/shared bumped to 1.6.0

## [1.4.0](https://github.com/bosens-China/loci/compare/cli-v1.3.1...cli-v1.4.0) (2026-08-03)

### Features

- 新增 Rspress 用户文档站 ([5566219](https://github.com/bosens-China/loci/commit/55662195419e8ffdf89f86de9f4187fc0648e93c))

### Bug Fixes

- 修复 CLI 编译产物运行失败 ([d77dbc5](https://github.com/bosens-China/loci/commit/d77dbc578066d135180817149c5239e7f1a65e62))

### Dependencies

- The following workspace dependencies were updated
  - devDependencies
    - @loci/runtime bumped to 1.1.3
    - @loci/shared bumped to 1.5.0

## [1.3.1](https://github.com/bosens-China/loci/compare/cli-v1.3.0...cli-v1.3.1) (2026-08-03)

### Dependencies

- The following workspace dependencies were updated
  - devDependencies
    - @loci/runtime bumped to 1.1.2
    - @loci/shared bumped to 1.4.0

## [1.3.0](https://github.com/bosens-China/loci/compare/cli-v1.2.1...cli-v1.3.0) (2026-08-03)

### Features

- 支持 CLI 与桌面端检测版本更新 ([0114ea1](https://github.com/bosens-China/loci/commit/0114ea157165be180de74211fa4aa69b749dd821))

### Dependencies

- The following workspace dependencies were updated
  - devDependencies
    - @loci/runtime bumped to 1.1.1
    - @loci/shared bumped to 1.3.0
