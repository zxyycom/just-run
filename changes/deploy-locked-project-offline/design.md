# Design

围绕 [#16](https://github.com/zxyycom/just-run/issues/16) 的多处安装用例，分开验证打包、安装、现场参数和服务接入。[使用说明](../../docs/installation/directory.md)维护命令和限制。

## Context

- [独立构建 JR](../../docs/development/guide.md#独立构建-just-run) 可生成由 Node 运行的 `just-run.min.mjs`。[作者构建](../../docs/distribution/build.md#交付服务入口)保留服务声明和[资源](../../docs/distribution/resources.md)，但[插件包](../../docs/distribution/package.md#检查包内文件与依赖)不含外部依赖的安装结果。
- [按锁换机](../../docs/installation/releases.md#按锁恢复)要备齐匹配平台的制品，目录源还要求同名源。这里要求使用方交出一个包，目标机无需另建源、联网或重新选版。
- [JR 的资源构建入口](../../scripts/resources.ts)准备随版插件和资料。[构建记录](../../plugins/build/index.ts)列出文件及摘要，但仅凭资源路径还不知道某个项目需要哪些文件。
- 现行[按需启动](../../docs/service/instances.md#选择与启停)由全局安装提供共享宿主；另有前台 `serve <配置路径>`。先试随包 JR 加显式配置，不改变[共享宿主的来源](../../docs/records/decisions/261219-anchor-shared-host-at-global-installation.md)。

## Goals / Non-Goals

首个用例是一个使用方项目、一个服务入口、同平台多处安装及显式升级。复用 `unify-project-delivery` 的[目录安装规则](../../docs/records/decisions/261224-install-from-sources-or-one-archive.md)。安装、启动、[预览与接入](../../docs/service/attachments.md#选择实现与换版)分别进行。不做全局安装、远程推送、跨平台构建、进程托管、运行中实例迁移或自动升级。

## Decisions

### Intended Change

1. **选择制品**：[打包入口](../../plugins/delivery/bundle.ts)按构建记录校验完整 JR 的入口和资源。默认插件由 JR 构建选择。项目根按精确版本、显式资源及静态导入收集。只在交付副本复读清单，避免把字段引用当作整份数据文件的分发授权。
2. **准备依赖**：用原项目的 JR 锁验证已安装的发行制品。只在交付副本中将引用指向带版本和摘要的本地快照。普通 Node 依赖在打包机的独立目录按 pnpm 锁离线恢复，保留包内相对链接。
3. **安装**：把安装入口和压缩数据写入一个可由 Node 直接运行的文件。还原时核对平台、路径、文件摘要和目标目录，委托同一套[原地升级](../../docs/records/decisions/261224-upgrade-managed-installations-in-place.md)逻辑切换。
4. **现场设置**：[部署配置](../../plugins/delivery/site.ts)只合并服务声明允许的端口、数据目录与该安装的显式覆盖。修改前校验，撤销后重算。本机身份在首次启动时创建。用[管理流程](../../docs/service/attachments.md#选择实现与换版)核准修订后接入项目。

### Resulting Impacts

按[应用布局](../../docs/records/decisions/261224-separate-jr-and-project-dependencies.md)分开 JR 与业务项目。入口按自身位置定位安装根，保留项目内的相对引用。用[随版普通包](../../docs/records/decisions/261224-deliver-settings-as-node-package.md)核对不同锁定版本，避免按特定包名分支。

按[隔离与证据](../../docs/testing/strategy.md#隔离与证据)分开两处安装的用户目录、JR 环境和数据目录。启动目录提供同名动作，用返回值及依赖实际路径区分加载来源。现场端口动态选取，停掉甲后乙才能复用默认端口。

## Risks / Trade-offs

按声明收集制品，避免复制工作区、用户目录或 `JR_HOME`。在打包端拒绝残留的开发机绝对路径。隔离打包机与目标机，分别检查实际加载结果和缺件时的失败。保留已有[任务绑定](../../docs/records/decisions/261216-freeze-hosted-bindings-per-submission.md)，不要为了撤销一个端口覆盖而重建服务状态或重新激活项目。

## Open Questions

本轮按维护者确认的范围验收 Linux 同机双目录。真实双机断网和 Windows 现场验证已排除，跨平台包链接、权限和中断恢复没有现场证据。

## Implementation Observations

Linux x86_64、Node 26.8.2、Bun 1.4.4、pnpm 11.9.0。初次手工试验只传请求文件会选中工作目录中的同名动作；改用安装入口定位项目后，执行安装根内的动作。

[交付专项](../../tests/distribution/project-delivery.integration.ts)用完整 JR、词表、锁定的 YAML 依赖及单个应用包在同机两处安装。空 PATH、从其他项目启动，分别授权后查词均为“苹果”、计数 1。撤销乙的端口覆盖后从原目录续计为 2。升级后直接调用运行 1.1.0，已授权的服务绑定仍运行 1.0.0。撤销覆盖采用新版默认端口，查词续计为 3；缺词表、摘要不符或无效端口会阻止启动。[发行锁测试](../../tests/distribution/delivery-releases.test.ts)移走发行源及打包机缓存后从交付副本实际调用动作。
