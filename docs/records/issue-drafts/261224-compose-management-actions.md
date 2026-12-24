# 组合请求如何判断构建、安装和查询是否成功？

状态：已收束 · 更新：2026-12-24

## 起因

维护者希望从普通请求选择[构建目标和可选依赖](261224-optional-plugin-bindings.md#常用命令能否共用一个构建动作)，再将制品交给安装动作。调用方需要直接拿到文件路径、安装记录或入口列表；前一步失败时，依赖它成功的步骤应停止。

## 思路怎么变了

命令能单独运行，不能证明它绑定的动作适合组合。[项目管理](../../../plugins/just-run/project/index.ts)已有共用的 [manageProject](../../../src/install.ts) 和 [queryEntries](../../../src/discovery.ts)，但导出的是[终端包装](../../../plugins/just-run/terminal.ts)。包装把成功值编码进 `stdout`，把异常变成带退出码的返回值。[安装测试](../../../tests/installation/install.test.ts)能验证底层函数抛错，[命令联验](../../../tests/installation/environment.integration.ts)能验证终端退出码，两者都不能代替从另一个动作调用。

Linux x86_64、Node 26.8.2、JR `ea71c9a`。在临时项目显式绑定源码插件，隔离用户目录与 `JR_HOME`，从 `global-jr run` 观察：

| 输入 | 实际结果 |
| --- | --- |
| 添加本地合成项目，再查 `pluginList` | 清单确实已写入。列表是 `stdout` 中的 JSON 文本；用 `ctx.get` 取值时，因动作未声明只读而被拒绝。 |
| 移除同一绑定两次 | 首次移除生效。再次移除时直接 CLI 退出 1，调用动作则返回 `exitCode: 1`，外层退出 0。 |
| 在父动作中 `await ctx.call(...)` 更新不存在的依赖 | 调用正常返回，后续标记执行了。无目标却指定来源的安装请求也有同样结果。 |
| 给服务的 `status` 和 `query` 传同一非法提交号 | 前者返回终端错误值，后者按动作契约拒绝输入。两者都没连接服务。 |

## 结论与去向

组合动作直接返回业务结果，调用失败抛错；[CLI](../../../plugins/cli/README.md#调用目标与输出)负责显示和退出状态。原样转发命令仍可返回终端结果。运行时不解释普通对象里的 `exitCode`，也不会把查到一份失败任务回执误判为查询失败。

保留常用命令作为预设，参数和返回值以各自的公开契约为准。[公开动作](../decisions/261217-describe-projects-through-manifests.md)让脚本能复用管理功能，不代替写入授权。全局启用、[链接和路径设置](../../installation/commands.md#管理独立命令)分别选择，路径默认预览。

### Change 分工

| Change | 验收例子与现行入口 |
| --- | --- |
| `compose-project-management-actions` | 父动作[接入并查询](../../installation/start.md#在请求中组合管理动作)时直接使用别名；移除不存在的绑定时停止。 |
| `unify-artifact-builds` | 从[一次请求](../../distribution/build.md#在请求中选择构建目标)选择交付目标和依赖，得到制品路径。 |
| `deliver-official-tool-actions` | 另一项目[绑定安装版工具](../../../plugins/README.md#组合随版工具动作)后制包、接入、查询；制包失败时接入次数为零。 |
| `defer-optional-plugin-bindings` | [#11 的条件回调](261224-optional-plugin-bindings.md)缺席时，本地查询照常返回。 |

服务管理、嵌套运行与设置编辑各有输入和授权边界；上面的结论只覆盖构建与项目管理。
