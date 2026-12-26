# 不装 CLI 或刷新插件，哪些功能仍应可用？

状态：已收束 · 更新：2026-12-24

## 起因

在[可选插件绑定 #11](https://github.com/zxyycom/just-run/issues/11) 中，同一棵命令树既能在提供方运行，也能挂到另一个项目。固定 YAML 给目录动作传入 `$extra.refresh` 回调。只有 `models --refresh` 需要它，普通 `models` 应返回本地目录。[System One #12](https://github.com/zxyycom/just-run/pull/12) 在实现里按需加载包，没有改变 JR 的绑定规则。

维护者又提出一个对照：不用终端的应用，应当能在不安装 CLI 插件的情况下使用完整的业务能力。

## 思路怎么变了

在 Linux、Node 26.8.2、JR `f257ff8` 下按 #11 复现。缺包时两边的 `check` 都返回 `pong`，但 `plugin list --project .` 失败，普通查询也在目录函数启动前失败。只在使用方放同名包无效。提供方补齐模拟包后，普通查询会加载刷新模块但不调用，显式刷新才调用一次。

枚举项目（当时的 `plugins/project/loader.ts`）和[预检回调](../../../plugins/schema/preflight.ts)都会在业务函数启动前因缺包停止。只改 `ctx.call` 太晚，全局跳过预检又会掩盖其他项目的错误。

同一版本下，从 Node 调用 [Object Store 客户端](../../../plugins/extensions/object-store/access.ts)未加载 `plugins/cli/`；用 `openProject` 执行 `check` 却加载了命令解析模块。两条路径都没启动终端，但它们的依赖不同。

### 依赖是按入口分开，还是在同一入口按条件使用？

[按入口组合](../decisions/261217-compose-just-run-as-a-project.md)能解决第一类问题。例如 Object Store 可以[从 Node 直接传参或读取设置](261224-plugin-settings.md#oss-的调用层次)，需要终端入口时再挂命令。项目入口是否延迟加载命令解析模块是另一项性能问题。

同一入口内，参数、上一步结果或调用方传入的回调都会改变实际依赖。维护者指出，作者无法穷举每项功能用到的插件。于是只声明绑定是否允许缺席，把分支选择交给业务函数。

### 常用命令能否共用一个构建动作？

维护者希望直接在 `run` 时选一版交付，不另设构建方案。在 JR `ea71c9a` 上复现：普通请求能传入选择，只有作者命令能使用 `devPlugins`；当时三个构建动作都返回终端结果，制包失败时外层请求仍以 0 退出。这也是[管理动作](261224-compose-management-actions.md)需要区分调用失败与终端结果的原因。

## 结论与去向

- [运行时可选](../decisions/261224-defer-absent-optional-callbacks.md)：提供方[声明可选包](../../composition/manifest.md)，只有确实缺席的回调保留为未验证目标。普通查询不执行刷新；请求刷新才报告别名和包名。直接调用、损坏的安装和已安装却缺少动作仍严格检查。
- [交付时选择](../decisions/261224-select-optional-bindings-at-build-time.md)：即使作者装好了刷新插件，也能在[构建请求](../../../plugins/build/docs/artifacts.md#在请求中选择构建目标)中显式省略可选回调；默认独立命令必须带齐。插件包保留外部引用，消费项目决定是否安装；离线应用以消费项目的锁为准。

[同包双项目联验](../../../tests/distribution/optional-plugin.integration.ts)对照依赖安装和省略时的预览、设置发现及刷新次数；[独立构建联验](../../../tests/distribution/artifact-build.integration.ts)对照完整与精简制品。
