# Design

按[入口分别验证调用、交付和维护](../../docs/records/decisions/261226-verify-independence-per-entry.md)，先区分已能独立调用的入口与仍需连带准备的源码。

## Context

在 `14ec4f1`（Linux x64，Node 26.8.2）分进程用 `registerHooks` 观察本仓公开导入，未做全新安装：

| 使用入口 | 观察与依据 |
| --- | --- |
| [Paths](../../plugins/paths/package.json) | 根、`/text`、`/location`、`/fingerprint`、`/lock` 只需本包和 Node；`/text` 复用根的普通文件检查。[Inputs](../../plugins/inputs/source.ts) 用流指纹暂存输入，[Sources](../../plugins/sources/cache.ts) 用位置比较和文本读写。 |
| [pnpm 随版目录](../../plugins/pnpm/bundled.ts) | 只调用 `bundledDigest` 也加载了 Sources 的 `package-name.ts`，没加载选源器。真正验名在 `catalog`。[包锁](../../plugins/pnpm/pnpm-lock.yaml)仍链接整个 Sources，后者[另声明 DSL 等依赖](../../plugins/sources/package.json)。pnpm 自己也用 semver 和 yaml。 |
| [来源解析](../../plugins/sources/source.ts) | 用 `/resolve` 选取 video-size 示例的本地清单会加载 DSL、发行和缓存模块。加载模块不等于访问发行源。 |

[共享锁](../../plugins/paths/file-lock.ts)把监听失败解释成调度器占用。[状态存储](../../plugins/service/state/store.ts)直接接收该错误；[启动方](../../plugins/service/client.ts)按 `cause.code` 等待；[withPnpm](../../plugins/pnpm/pnpm.ts)已有工作区提示，但原因链仍带调度器建议。

## Goals / Non-Goals

文件锁只提供互斥和失败事实；验名不读清单、不选版。保留有实际用途的子入口，不建公共杂物包，不按函数拆包，不统一发行名、命令名和 pnpm 版本选择器的语法。

## Decisions

### Intended Change

**文件锁**。Paths 保留规范路径、平台端点、`{ path, unlock }` 和原始错误原因。锁冲突由调用方按用途处理：

- `openStore` 指明状态占用。启动方只在 `.start` 锁的 `cause.code === "EADDRINUSE"` 时重新探活、等待。
- pnpm 在工作区根 `package.json` 上互斥。其他读写或监听错误按原因上报。

**包名判定**。[packageName](../../plugins/sources/package-name.ts) 与 [settingsId](../../plugins/settings/contract.ts) 都检查单名或 `@scope/name` 的长度、分段、尾点和设备名。[设置发现](../../plugins/declarations/settings.ts)也用前者。

先验证能否在 [isDeviceName](../../plugins/paths/index.ts) 所在包共用路径段判定。只收拢语义相同的规则，Paths 仍只依赖 Node。
非空文本检查复用第 2 项确定的值入口，调用方提供字段位置。

### Resulting Impacts

- 保留 `@just-run/sources/package-name` 的签名和诊断，复用同一判定。pnpm 和 Settings 校验直接用轻量入口；[pnpm 清单](../../plugins/pnpm/package.json)与锁同步去掉无用链接，保留自身依赖。
- 仍由 [Sources](../../plugins/sources/packages.ts) 查声明、实际链接和包身份，由 Declarations 决定何时从提供方推导设置标识。真正选源的调用方不删依赖。

## Risks / Trade-offs

只改顶层报错会漏掉错误链，丢失错误码会打断并发启动。只改成延迟导入也无法消除安装前提：现有 `node_modules` 可含未声明链接，必须用新目录核对真实目标。流指纹仍应一次读取完成摘要和可选复制。

## Open Questions

第 2 项落地后，哪个现有入口能同时满足名称语义和独立恢复？若候选会扩大 Paths 依赖或让 Settings 反向加载选源，在实施前用对照结果修订落点，不先定新包。

## 验收记录

Linux x86_64、Node 24.18.0 / 26.8.2、Bun 1.4.4、pnpm 11.9.0。按[入口依赖图](../../docs/architecture/dependencies.md)核对源码和生产依赖。

- 在仓库外使用独立存储和本机缓存的回环元数据，按锁离线恢复四组依赖，无断链。Paths 仍只依赖 Node；pnpm 不装 Sources。
  单独验名只加载三个轻量模块。Sources 原导出和字段位置保留；README 入口与文件、路径边界、HTTPS、指纹及分块复制对照通过。
- `node --test` 覆盖包绑定、来源、可选项、Settings 和存储等，含输入、普通构建及 Settings 制品的 46 项复验通过。214 与 215 字符、设备名、尾点、越界名称及换源符合预期。
- `node tests/installation/pnpm.integration.ts` 8 项通过，跨成员争锁保留 EADDRINUSE，原因链没有调度建议；失败不接入，回滚还原锁与模块，兄弟项目未改动。
  `node --test tests/installation/bundled-packages.integration.ts` 通过。注入 EACCES 不误报竞争。
- `node tests/service/service.integration.ts` 临时服务并发首启取得相同实例，服务端仍能识别状态占用；`bun run gate` 12 项全过。未验证 Windows 或现场部署。
