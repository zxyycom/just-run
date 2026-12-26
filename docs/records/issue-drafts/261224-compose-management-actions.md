# 组合请求如何判断构建、安装和查询是否成功？

状态：已收束 · 更新：2026-12-24

## 起因

维护者希望从普通请求选择[构建目标和可选依赖](261224-optional-plugin-bindings.md#常用命令能否共用一个构建动作)，再将制品交给安装动作。调用方需要直接拿到文件路径、安装记录或入口列表；前一步失败时，依赖它成功的步骤应停止。

## 思路怎么变了

在 JR `ea71c9a`，[项目管理](../../../plugins/manager/index.ts)把[终端包装](../../../plugins/cli/terminal.ts)也作为动作导出。CLI 能正确显示结果和退出码，但父动作得到的是终端对象。为核对两种入口的差异，在 Linux x86_64、Node 26.8.2 下隔离用户目录与 `JR_HOME`，从另一个项目用 `global-jr run` 调用当时的实现：

| 输入 | 实际结果 |
| --- | --- |
| 添加本地合成项目，再查 `pluginList` | 清单确实已写入。列表是 `stdout` 中的 JSON 文本；用 `ctx.get` 取值时，因动作未声明只读而被拒绝。 |
| 移除同一绑定两次 | 首次移除生效。再次移除时直接 CLI 退出 1，调用动作则返回 `exitCode: 1`，外层退出 0。 |
| 在父动作中 `await ctx.call(...)` 更新不存在的依赖 | 调用正常返回，后续标记执行了。无目标却指定来源的安装请求也有同样结果。 |

## 结论与去向

构建和项目管理动作直接返回业务结果，调用失败抛错；[CLI](../../../plugins/cli/README.md#调用目标与输出)负责显示和退出状态。原样转发命令仍可返回终端结果。[组合测试](../../../tests/installation/management-actions.test.ts)从调用方区分两种情况：正常返回 `{exitCode: 1}` 可以继续，管理动作抛错则停止。

保留常用命令作为预设，参数和返回值以各自的公开契约为准。[公开动作](../decisions/261217-describe-projects-through-manifests.md)让脚本能复用管理功能，不代替写入授权。全局启用、[链接和路径设置](../../../plugins/install/docs/commands.md#管理独立命令)分别选择，路径默认预览。

[安装版联验](../../../tests/distribution/tool-actions.integration.ts)把[构建](../../../plugins/build/docs/artifacts.md#在请求中选择构建目标)返回的制品路径交给[接入与查询](../../composition/tools.md#在请求中组合管理动作)，分别核对制包失败时没有接入、接入失败时没有查询。
