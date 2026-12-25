# 交付可组合的插件包

准备 [pnpm 11.9.0](../installation/dependencies.md#pnpm-与工作区)、Bun 和 tar。项目根需要有带包名和精确版本的 `package.json` 及提供公开入口的 [`jr.yaml`](../projects/create.md)。包版本取自 `package.json`；要让 JR 也报告同一版本，在 `jr.yaml` 写 `version: ./package.json#/version`。

插件包保留可组合的命令树。要给用户一条可直接运行的 Node 命令，改用[独立构建](build.md#分发命令树)。

## 检查包内文件与依赖

- pnpm 先按 `files` 和忽略规则选文件。包含 `jr.yaml`、实现及其相对导入、组合请求、外置 Schema 和引用的数据。生成或重排资料用 [`resources`](resources.md#随项目交付资源)。有 `publishConfig.directory` 时，进入实际交付项目打包。
- JR 项目依赖用包内相对清单路径或 `{package: 包名}`。所选入口和完整交付的子项目用到的运行库与插件包须列入 `dependencies` 或 `optionalDependencies`，并在打包前安装；[可选回调插件](#让消费方选择是否安装回调插件)见下文。外部包由消费方安装。
- 用 JS/TS 模块或 YAML 请求作为入口，核对[模块与资源定位](resources.md#模块与资源定位)。`pack` 在临时副本中检查引用和导出，保留命令树；需要转换时（如包内 TypeScript）在入口同目录生成 `.mjs` 并改写副本中的绑定。
- 打包移除根和包内项目清单副本的顶层作者字段 `commands`、`devPlugins`。只交付运行所需的文件：作者请求及资料是否随包，仍由 pnpm 文件规则和资源声明决定。

## 让消费方选择是否安装回调插件

在提供方[标记可选包绑定](../projects/manifest.md#公开入口与依赖)，并在其 `package.json` 中将包列入 `optionalDependencies`。包保留这项外部依赖，由消费方选择是否安装。

打包时，固定请求可以在[回调位置](../plugins/binding.md#回调参数)引用同一项目直接声明的缺席可选包。跨项目间接引用、直接调用、普通槽位调用和命令挂载仍须解析到实现。

## 选择入口和内联库

[构建动作](build.md#在请求中选择构建目标)的 `target: pack` 默认交付全部入口，外置 Node 包。要定制交付范围：

- **选入口**：`entries` 只裁剪根项目的公开入口和绑定。所选命令树和固定请求使用的内部动作、槽位及回调照常随包。运行时构造的动作名或使用方稍后传入的回调无法靠静态引用选全；要保留这些目标，可省略 `entries` 或将它们也选为公开动作。裁剪入口不会自动清理 `package.json` 中的其他依赖。
- **交付子项目**：包内相对清单引用按完整子项目交付。挂载其源码片段时还会检查片段的目标；需要转换片段目标时，改挂子项目的公开命令树，或使用 Node 可直接加载的模块。
- **选内联库**：`packages` 按 `dependencies` 或 `optionalDependencies` 中的包名指定 `inline` 或 `external`。内联库从制品的外部依赖中移除；`{package: 包名}` 的 JR 项目引用须外置。如果内联会改变库的外部导入位置或 `require.resolve()` 的路径，保留该库为外部依赖。

## 打包与验收

1. 在受信的作者目录[恢复依赖](../installation/dependencies.md#恢复已有依赖)，再执行 `global-jr pack ../tool.tgz`。省略输出路径时写入 `dist/`，返回的 `file` 是压缩包路径。已有同名包时另选新路径。
2. 把包放在使用方目录旁，在使用方执行 `global-jr add ../tool.tgz --project .`。用 `global-jr project list --project .` 查看[依赖别名](../projects/create.md#包依赖与默认动作)。保留本地压缩包，供日后按锁恢复。
3. 在没有作者目录的环境复跑挂载后的帮助、命令、请求和资源读取。见[同一项目从源码切换到包](../../examples/plugin-package.md#从源码联调到插件包)。

要区分原包导出名和挂载后的命令名，用[依赖别名和命令路径](../../plugins/README.md#区分提供方和使用方)分别查询。

### 临时指定版本与跟随依赖

在请求中调用 `builder.build` 的 `target: pack` 时，传精确的 `version` 可让包内 `package.json`、根 `jr.yaml`、根资源生成动作、默认输出文件名和返回的版本使用同一试版号。不改写源码，也不联动包内子项目。省略 `version` 时，包版本取自 `package.json`，JR 版本仍按清单解析。

`dependencies` 只覆盖已声明的 `dependencies` 或 `optionalDependencies`。制包核对作者目录中已安装的直接依赖包名和完整版本（含 `+` 后的构建标识），即使是 `link:` 依赖也必须匹配。未安装或不匹配时不生成插件包。外置包的运行依赖改为指定的精确版本；内联包仍从制品运行依赖中移除。此操作不安装依赖，也不更新源码声明或锁文件。

例如，[版本核对示例](versions.md#普通项目示例)中的插件要跟随已安装的 `demo-lib@1.3.0` 并保留插件独立版本，可在同一工具项目中运行以下请求。注意这里的映射值是**精确版本**，而 `builder.version` 的同名字段接收文件路径数组。

```yaml
run:
  $builder.build:
    target: pack
    project: ./demo/plugin
    dependencies: {demo-lib: "1.3.0"}
```

示例插件还须按本页准备公开入口和包内文件。核对解包后 `package.json` 的 `version` 仍为 `0.4.0`，`dependencies.demo-lib` 为 `1.3.0`。
