# 交付可组合的插件包

`global-jr pack` 可以交付 Node 模块、JR 动作和命令树。要给用户一条可直接运行的命令，改用[独立构建](build.md#分发命令树)。

准备 [pnpm 11.9.0](../installation/dependencies.md#pnpm-与工作区)、Bun 和 tar。
在项目根的 `package.json` 声明包名和精确版本，用 `exports` 公开 Node 模块。
需要向 JR 项目提供动作或命令时，再用 [`jr.yaml`](../projects/create.md) 声明对应入口。

包版本取自 `package.json`；要让 JR 也报告同一版本，在 `jr.yaml` 写 `version: ./package.json#/version`。

## 交付 Node 库

例如在空目录中写入 `package.json`：

```json
{
  "name": "text-count",
  "version": "1.0.0",
  "type": "module",
  "exports": { ".": "./count.ts" }
}
```

在 `count.ts` 写 `export const count = ({text}: {text: string}) => [...text].length;`。
在作者项目准备 TypeScript 7，运行 `global-jr pack ../count.tgz`。

- 直接指向 `.ts` 或 `.mts` 的模块入口生成 ESM 和类型声明。
- 已能在 Node 加载的 JS 入口及配套文件由 pnpm 选入包中。

在另一个空目录执行 `pnpm add ../count.tgz`，再运行：

```sh
node --input-type=module -e "import {count} from 'text-count'; console.log(count({text:'abc'}))"
```

应输出 `3`。

### 给同一实现增加 JR 动作

要让同一个函数也能在请求中使用，在作者目录补一份 `jr.yaml`：

```yaml
exports:
  actions:
    count: ./count.ts#count
```

再次打包到新路径，默认同时公开模块和动作。要只交付模块，在[构建请求](build.md#在请求中选择构建目标)里选择子路径：

```yaml
run:
  $builder.build:
    target: pack
    project: ./text-count
    out: ./library.tgz
    entries: {modules: ["."]}
```

`modules` 填 `package.json` 的导出名，如 `.` 或 `./client`；只要 JR 动作则写 `entries: {actions: [count]}`。
入口裁剪控制公开名称；实际随包文件仍需核对 `files` 和忽略规则。

需要指定编译配置时，传项目内的相对路径，如 `tsconfig: ./tsconfig.build.json`。
声明生成与类型检查是两步，交付前在消费项目中用 `tsc --noEmit` 核对公开类型。

### 在 Node 中调用构建插件

- 交付压缩包：从 `@just-run/build/artifact` 导入 `artifact`，传入与构建动作相同的参数。
- 只生成模块目录：从 `@just-run/build/library` 导入 `buildLibrary`，用绝对路径指定 `project` 和空的 `out`。
  它编译直接指向 TypeScript 源码的入口，`entries` 填子路径数组。调用方负责静态资源和归档。

## 检查包内文件与依赖

- pnpm 先按 `files` 和忽略规则选文件。交付 JR 入口时，包含 `jr.yaml`、实现及其相对导入、组合请求、外置 Schema 和引用的数据。生成或重排资料用 [`resources`](resources.md#随项目交付资源)。有 `publishConfig.directory` 时，进入实际交付项目打包。
- JR 项目依赖用包内相对清单路径或 `{package: 包名}`。所选入口和完整交付的子项目用到的运行库与插件包须列入 `dependencies` 或 `optionalDependencies`，并在打包前安装；[可选回调插件](#让消费方选择是否安装回调插件)见下文。外部包由消费方安装。
- 用 JS/TS 模块或 YAML 请求作为入口，核对[模块与资源定位](resources.md#模块与资源定位)。`pack` 在临时副本中检查引用和导出，保留命令树；需要转换时（如包内 TypeScript）在入口同目录生成 `.mjs` 并改写副本中的绑定。
- 打包从根和包内项目的交付清单移除 `commands` 和默认未选入的 `dev: true` 绑定。只交付运行所需的文件：作者请求及资料是否随包，仍由 pnpm 文件规则和资源声明决定。

## 让消费方选择是否安装回调插件

在提供方[标记可选包绑定](../projects/manifest.md#公开入口与依赖)，并在其 `package.json` 中将包列入 `optionalDependencies`。包保留这项外部依赖，由消费方选择是否安装。

打包时，固定请求可以在[回调位置](../plugins/binding.md#回调参数)引用同一项目直接声明的缺席可选包。跨项目间接引用、直接调用、普通槽位调用和命令挂载仍须解析到实现。

## 选择入口和内联库

[构建动作](build.md#在请求中选择构建目标)的 `target: pack` 默认交付全部入口，外置 Node 包。要定制交付范围：

- **选开发绑定**：`bindings: {别名: include}` 将根项目的开发绑定选入交付，移除交付副本中的 `dev`；被排除的绑定若仍被必需路径引用，须选入或调整入口。选入 Node 项目包仍须在 `dependencies` 或 `optionalDependencies` 中声明并安装。
- **选入口**：`entries` 只裁剪根项目的公开入口和绑定。所选命令树和固定请求使用的内部动作、槽位及回调照常随包。运行时构造的动作名或使用方稍后传入的回调无法靠静态引用选全；要保留这些目标，可省略 `entries` 或将它们也选为公开动作。裁剪入口不会自动清理 `package.json` 中的其他依赖。
- **交付子项目**：包内相对清单引用按完整子项目交付。挂载其源码片段时还会检查片段的目标；需要转换片段目标时，改挂子项目的公开命令树，或使用 Node 可直接加载的模块。
- **选内联库**：`packages` 按 `dependencies` 或 `optionalDependencies` 中的包名指定 `inline` 或 `external`。

  对生成类型声明的库，构建器将内联包的类型引用改写为包内路径。用 `tsconfig` 纳入对应源码，确保可生成这些声明。
  在消费项目运行 `tsc --noEmit`，确认无需访问作者目录。生成的库清单省去开发依赖。

  内联库从制品的外部依赖中移除；`{package: 包名}` 的 JR 项目引用须外置。如果内联会改变库的外部导入位置或 `require.resolve()` 的路径，保留该库为外部依赖。

## 临时指定版本与跟随依赖

用[随版构建动作](build.md#在请求中选择构建目标)制包时，分别选择要改变的版本：

- `version` 指定根插件的精确试版号。包内 `package.json`、根 `jr.yaml`、根资源生成动作、默认文件名和返回版本一起采用它。子项目各自定版。省略时，包版本按作者的 `package.json`，JR 版本按清单解析。
- `dependencies` 按 `dependencies` 或 `optionalDependencies` 中的直接包名指定精确版本。即使是 `link:` 来源，也须先在作者项目安装同名同版的包（含构建标识）；缺包或版本不符时制包失败。外置依赖在包内改为该精确版本，内联库仍从运行依赖中移除。

这两个参数只影响本次交付副本。要更新源码声明，用[版本动作](versions.md)；其中的 `dependencies` 按包名列出待改的文件。

例如，只固定依赖、保留插件版本。在已绑定 `builder` 的工具项目中，将[笔记示例](../../examples/command-tree/jr.yaml)所在目录复制为 `./plugin`，再创建两个文件：

- `lib/package.json`：`{"name":"demo-lib","version":"1.3.0"}`。
- `plugin/package.json`：`{"name":"notebook","version":"1.0.0","dependencies":{"demo-lib":"link:../lib"}}`。

在 `plugin/` 执行 `pnpm install --offline --ignore-scripts` 建立本地依赖链接。回到工具项目，将以下请求保存为 `pack-notes.yaml`，执行 `global-jr run pack-notes.yaml`：

```yaml
run:
  $builder.build:
    target: pack
    project: ./plugin
    out: ./notebook.tgz
    dependencies: {demo-lib: "1.3.0"}
```

用 `tar -xOf ./notebook.tgz package/package.json` 核对 `version` 仍为 `1.0.0`、`dependencies.demo-lib` 为 `1.3.0`。此例只核对包声明；实际交付时使用方还需能取得该精确版本。

## 打包与验收

1. 在受信的作者目录[恢复依赖](../installation/dependencies.md#恢复已有依赖)，再执行 `global-jr pack ../tool.tgz`。省略输出路径时写入 `dist/`，返回的 `file` 是压缩包路径。已有同名包时另选新路径。
2. 把包放在使用方目录旁，在使用方执行 `global-jr add ../tool.tgz --project .`。用 `global-jr project list --project .` 查看[依赖别名](../projects/create.md#包依赖与默认动作)。保留本地压缩包，供日后按锁恢复。
3. 在没有作者目录的环境复跑挂载后的帮助、命令、请求和资源读取。见[同一项目从源码切换到包](../../examples/plugin-package.md#从源码联调到插件包)。

要区分原包导出名和挂载后的命令名，用[依赖别名和命令路径](../plugins/query.md#区分提供方和使用方)分别查询。
