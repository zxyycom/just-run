# 不装 CLI 或刷新插件，哪些功能仍应可用？

状态：讨论中 · 更新：2026-12-24

## 起因

在[可选插件绑定 #11](https://github.com/zxyycom/just-run/issues/11) 中，同一棵命令树既能在提供方运行，也能挂到另一个项目。固定 YAML 给目录动作传入 `$extra.refresh` 回调。只有 `models --refresh` 需要它，普通 `models` 应返回本地目录。[System One #12](https://github.com/zxyycom/just-run/pull/12) 在实现里按需加载包，没有改变 JR 的绑定规则。

维护者又提出一个对照：不用终端的应用，应当能在不安装 CLI 插件的情况下使用完整的业务能力。

## 思路怎么变了

在 Linux、Node 26.8.2、JR `f257ff8` 下按 #11 复现。缺包时两边的 `check` 都返回 `pong`，但 `plugin list --project .` 失败，普通查询也在目录函数启动前失败。只在使用方放同名包无效。提供方补齐模拟包后，普通查询会加载刷新模块但不调用，显式刷新才调用一次。

这里有两处检查：[项目枚举](../../../src/project.ts)会读取依赖；[请求展开](../../../src/request.ts)也会收集回调目标，[预检](../../../src/bindings.ts)要求目标已绑定。只改 `ctx.call` 太晚，全局跳过预检又会掩盖其他项目的错误。

**不用 CLI 和不加载 CLI 模块是两件事**。同一源码下跟踪 Node 模块加载，用 `createRuntime` 调用 [Object Store 的 Node 客户端](../../../plugins/object-store/access.ts)准备模拟对象，再由客户端签发链接，全程未加载 `plugins/cli/`。改用 `openProject` 执行 `check`，没有启动命令行，却加载了命令树、挂载、调用名和命令解析模块。[纯运行时打包](../../../scripts/pack-runtime.ts)对 CLI 依赖的检查不覆盖项目入口。

## 当前判断与下一步

先判断依赖能否随入口分开交付。只有同一入口根据运行时参数选择回调时，才考虑放宽缺包检查。

### 能分开交付：按入口备齐依赖

沿用[按入口组合](../decisions/261217-compose-just-run-as-a-project.md)的方向。对底层可选的能力，可以是上层入口的必需依赖。提供方随入口带齐实现，用户自己的配置文件和凭据不随包交付。例如使用方安装 Object Store 后，需要命令才挂载它：

```yaml
plugins:
  store: {package: "@just-run/object-store"}
exports:
  cli:
    storage: store#cli/object
```

`jr storage put sample.txt` 需要解析命令和读取默认配置。[JR 自带命令树解析](../../../plugins/cli/README.md)，不必再绑定一个 `cli` 插件。Node 目前可直接传参。`share-object-store-defaults` 拟让 Node 也能[按配置创建客户端](261224-plugin-settings.md#oss-的调用层次)，由默认入口带齐设置读取能力。两种 Node 用法都无需挂载命令。

是否还要让只用动作的 `openProject` 避免加载命令解析模块，需单独判断。

### 同一入口按条件调用：讨论可选绑定

`defer-optional-plugin-bindings` 只承接 #11 的条件回调。提议由提供方标记 `extra: {package: "@fixture/extra", optional: true}`。现有[项目引用](../../../src/install-release.ts)不支持这个写法，包管理器的 `optionalDependencies` 也不会放宽 JR 预检。拟议行为：

- 只有提供方已标为可选、已声明为[直接依赖](../../../src/package-project.ts)且确实未安装的包，才记为缺席。列出其余公开入口，不虚构缺包的导出，也不从使用方或全局环境借用同名包。
- 仅对传入的回调允许保留这个缺包状态。预检仍检查表达式、空占位和调用方契约。实际 `ctx.call` 时报告别名和包名，不能假报刷新成功。直接执行该动作仍应报错。
- 包存在时沿用提供方的绑定和[双方契约校验](../decisions/261216-validate-callbacks-at-use.md)。必需依赖、坏链接、错误清单和已安装包缺少目标动作仍按原规则报错。

待决定：缺包时 JR 能确认别名，却无法证明包会导出 `refresh`。是否接受成员拼写错误暂时无法发现？若接受，预览应怎样提示这项未完成的检查？
