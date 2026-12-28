# Proposal

本计划让 JR 和插件在交给 pnpm 制包前就准备好可运行的 Node 项目，不改变使用方的插件来源。

## Why

原流程先制包，再解包转换，必要时重新封装。pnpm 选完文件后，入口和资源还可能改变。JR 自身又有大量私有源码链接，直接发布仓库根包会把内部拆分变成使用方的安装前提。

## Outcome

作者能检查 JR 宿主目录并直接运行 `pnpm pack`。插件作者沿用 `pack`，得到 pnpm 从准备好的目录生成的原包。

两个仓库外项目能按各自的锁安装不同版本的 JR 和同一插件，移开源码后从本地入口搜索、挂载和调用，升级一方不影响另一方。

## Scope

### Intended Change

- 为本仓默认组合提供 `build:node`，输出含双入口、子清单、运行模块和随版资料的目录。
- 调整 Build 的通用制包顺序，在临时目录准备模块、声明与资源，再由 pnpm 制包。保留原压缩包和回执接口。

### Resulting Impacts

核对宿主内部导入、开发绑定、服务工作进程、插件公开入口及外部依赖。保留源码、pnpm 包和 JR 发行依赖各自的解析方式。无需合并开发工作区、改全局默认版或变更离线安装协议。

## Success Criteria

- 拒绝覆盖已有输出。生产依赖不含仓库私有链接；原包在独立项目冻结恢复后，移开作者目录和制包目录仍能调用。
- 两版宿主分别从自己的本地入口运行。逐项切换 `JR_HOME`、宿主和命令范围，核对实际入口、绑定及结果。同名插件的搜索、点查与调用使用同一绑定；一方升级后另一方仍可按原锁恢复。
- 验证命令重挂、动作钩子、外置资源、Node 导入和承诺的类型。默认宿主另验构建、服务工作进程、随版工具与资料。原有独立构建、插件包、发行源和离线交付仍可用。

## Affected Owners

- JR 仓库：[根组合](../../jr.yaml)、[宿主目录准备](../../scripts/prepare-node-project.ts)、[启动](../../plugins/launcher/source.ts)及[构建验收](../../docs/development/build.md#将-jr-作为普通-node-项目制包)。
- 插件：[Build 制包](../../plugins/build/docs/package.md#检查包内文件与依赖)、[pnpm 适配](../../plugins/pnpm/pnpm.ts)、[Sources 选源](../../plugins/sources/source.ts)及[Manager 搜索](../../plugins/manager/docs/search.md#限定范围)。
