# 验证项目、命令与安装

[文档导航](../document-navigation.md) · [复跑入口](../development/guide.md#维护与复跑) · [隔离与证据](strategy.md#隔离与证据)

在 JR 根目录运行。只核对公开声明时，先用 [`node workflows/capabilities.ts`](../../workflows/capabilities.ts) 做只读检查。要执行示例或验证打包，再点名相应场景：

```sh
node workflows/capabilities.ts count transform
node workflows/capabilities.ts package
```

第一条检查预览、示例错误位置和回调替换。第二条把插件包移出作者目录，对照改名挂载和独立命令，需 pnpm 11.9.0、Bun 和 tar。

## 从清单到调用

| 问题 | 命令与观察点 |
| --- | --- |
| 根命令为什么没随声明变化？ | [`node workflows/root-manifest.ts`](../../workflows/root-manifest.ts) 在临时副本中改绑定和选项名，对比源码与独立制品两个入口的范围、行为和帮助（Bun） |
| 找到了哪个项目或动作？ | [`node workflows/project.ts`](../../workflows/project.ts) 查最近清单、作用域和冲突；[`node workflows/mounts.ts`](../../workflows/mounts.ts) 查跨项目挂载；[`node workflows/discovery.ts`](../../workflows/discovery.ts) 查项目与插件查询 |
| 命令拿到哪些参数和调用信息？ | [`node workflows/command-tree.ts`](../../workflows/command-tree.ts) 查声明诊断、帮助、分派与转发；[`node workflows/structured-cli.ts`](../../workflows/structured-cli.ts) 对照源码挂载和单文件命令的目录、别名与文件或管道输入（Bun） |
| 路径和附件是否随调用方式变化？ | [`node workflows/inputs-invocation.ts`](../../workflows/inputs-invocation.ts) 查同名文件、`baseDir`、stdin 冲突、1 MiB 边界与取消清理；[`node workflows/inputs.ts`](../../workflows/inputs.ts) 查摘要去重、损坏补件与中断清理 |
| 声明和回调在哪一步校验？ | [`node workflows/manifest-dsl.ts`](../../workflows/manifest-dsl.ts) 查跨文件声明；[`node workflows/schema-inputs.ts`](../../workflows/schema-inputs.ts) 查原生 `$ref`、槽位与回调；[`node workflows/declarations.ts`](../../workflows/declarations.ts) 查声明生成、双方校验和安装后离线调用（Bun） |
| 模板或组合请求怎样执行？ | [`node workflows/local.ts`](../../workflows/local.ts) 查模板和调用快照；[`node workflows/composition.ts`](../../workflows/composition.ts) 查组合运行；[`node workflows/cli-plugin.ts`](../../workflows/cli-plugin.ts) 查组合中的 CLI 动作（Bun） |
| [固定组合](../distribution/composition.md)能独立运行吗？ | [`node workflows/build-composition.ts`](../../workflows/build-composition.ts) 查回调、转导、依赖裁剪和交付；[`node workflows/fixed-admission.ts`](../../workflows/fixed-admission.ts) 查准入、嵌套及超限时业务未执行。两者都需 Bun，后者可再传入 CLI 文件路径 |

按[程序接口](runtime.md#验证程序接口和接入)核对定向加载和重复调用，按[资源调度](scheduling.md#选择准入场景)核对进程内等待、取消与共池。

## 从安装到查询

下面涉及 pnpm 的场景使用本地包和隔离存储。准备 [pnpm 11.9.0](../installation/dependencies.md#pnpm-与工作区)，在 Windows 上确认 JR 能找到 `pnpm.exe` 或 PATH 目录下的 `node_modules/pnpm/bin/pnpm.mjs`。涉及路径别名、依赖链接或重定向的工作流要能在临时目录创建目录联接。

| 核对目标 | 命令与运行条件 |
| --- | --- |
| 作用域、版本与来源 | [`node workflows/environment.ts`](../../workflows/environment.ts) 对照源码、安装版和显式项目选择（Bun、离线 pnpm）；[`node workflows/versions.ts`](../../workflows/versions.ts) 查版本；[`node workflows/sources.ts`](../../workflows/sources.ts) 查选源与更新 |
| 发行安装和链接 | [`node workflows/install.ts`](../../workflows/install.ts) 查项目锁、缺件恢复与独立链接；[`node workflows/artifact-store.ts`](../../workflows/artifact-store.ts) 查制品复用；[`node workflows/setup.ts`](../../workflows/setup.ts) 只用临时 shell 配置验证路径设置 |
| 直接安装作者目录 | [`node workflows/install-author.ts`](../../workflows/install-author.ts) 查内置构建、升级、同版保护和离线恢复（Bun） |
| 包管理 | [`node workflows/pnpm.ts`](../../workflows/pnpm.ts) 查写入范围、冻结恢复与失败回滚；[`node workflows/manage-tools.ts`](../../workflows/manage-tools.ts) 查源码联调和短命令。两者使用真实 pnpm |
| 包依赖与挂载 | [`node workflows/package-project.ts`](../../workflows/package-project.ts) 查直接包依赖与默认动作；[`node workflows/plugin-package.ts`](../../workflows/plugin-package.ts) 查交付后再挂载、构建边界与缺件诊断（离线 pnpm、Bun、tar） |
| 制品按路径查询 | [`node workflows/descriptions.ts`](../../workflows/descriptions.ts) 对照源码、包、移位的独立命令和安装版，核对选版、示例资源、旧制品诊断并另验能否挂载（离线 pnpm、Bun、tar） |

要检查 JR 自身的两轮构建、资源和全新安装，按[构建与首装演练](../development/build.md)选择。
