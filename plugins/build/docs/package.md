# 交付可组合的插件包

`global-jr pack` 将 Node 模块、JR 动作或命令树交付为 `.tgz`。其他项目可[安装后重新挂载命令和调用动作](#打包与验收)。只想给用户一条直接运行的命令，改用[独立构建](artifacts.md#分发命令树)。

以下介绍内置制包行为；有 `commands.pack` 时，命令优先执行[作者请求](artifacts.md#作者请求与内置实现)。只处理受信项目。

## 准备制包环境

在实际交付的项目目录打包。若设置了 `publishConfig.directory`，先切换到它指定的目录。在 PATH 中提供 [pnpm 11.9.0](../../install/docs/dependencies.md#pnpm-与工作区)，再按项目补齐工具：

- **系统 tar**：以下任一情况都要从归档读取 `package/package.json`。每次读取的输出缓冲上限为 4 MiB，按解压后的清单字节计。
  - **临时包**：项目在 pnpm 工作区内或声明了 `publishConfig`，JR 需要取得 pnpm 生成的发布清单。
  - **最终包**：交付的 JR 清单或挂载的命令片段展开时直接或间接读取包根的 `package.json`，JR 需要[复核归档中的数据](#从包清单取值)。
- **Bun**：检查 JR 绑定的 JS/TS 模块、编译 TypeScript 库或内联依赖时需要。只交付 Node 可直接加载的 JS 库且依赖外置时，pnpm 可直接选取原文件。
- **TypeScript 7**：[生成模块声明](#生成-typescript-模块声明)时，在作者项目准备编译器及对应平台的原生包。

在项目根的 `package.json` 声明包名和精确版本，用 `exports` 公开 Node 模块。提供 JR 动作或命令时，再用 [`jr.yaml`](../../../docs/composition/exports.md) 声明入口。
要共用版本号，见[从包清单取值](#从包清单取值)。

## 交付 Node 库

例如在新建的 `text-count/` 目录中写入 `package.json`：

```json
{
  "name": "text-count",
  "version": "1.0.0",
  "type": "module",
  "exports": { ".": "./count.ts" }
}
```

在 `count.ts` 写 `export const count = ({text}: {text: string}) => [...text].length;`。
准备好 Bun 和 TypeScript 7 后，在 `text-count/` 运行 `global-jr pack ../count.tgz`。

- 直接指向 `.ts` 或 `.mts` 的模块入口生成 ESM 和类型声明。
- 已能在 Node 加载的 JS 入口及配套文件由 pnpm 选入包中。

在 `text-count/` 旁新建 `consumer/`，写入 `consumer/package.json`（如 `{"name":"consumer","private":true}`）。
进入 `consumer/`，执行 `pnpm add ../count.tgz`，再运行：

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

再次打包到新路径，默认同时公开模块和动作。要只交付模块，在 `text-count/` 的父目录[绑定随版动作](../../distribution/README.md#核对动作来源和项目版本)，从该目录运行以下[构建请求](artifacts.md#在请求中选择构建目标)：

```yaml
run:
  $builder.build:
    target: pack
    directory: ./text-count
    out: ./library.tgz
    entries: {modules: ["."]}
```

`modules` 填 `package.json` 的导出名，如 `.` 或 `./client`；只要 JR 动作则写 `entries: {actions: [count]}`。
入口裁剪控制公开名称；实际随包文件仍需[核对 `files` 和忽略规则](#检查包内文件与依赖)。

如果 `jr.yaml` 只声明[随包资源](resources.md#随项目交付资源)，请像上例一样显式选 `entries.modules`。默认打包会检查这份清单的公开入口，没有 JR 动作或命令就会失败。

只选模块时，包根不交付 `jr.yaml`，不检查未选的 JR 依赖。根清单声明的资源仍随包交付，包括准备动作生成的文件。`package.json` 中的运行依赖仍按[依赖选择](#选择入口和内联库)处理。

### 生成 TypeScript 模块声明

选中直接指向 `.ts` 或 `.mts` 的 Node 模块入口时，构建器生成声明，并从交付清单移除 `devDependencies`。
只有这时才可在 `entries` 旁指定 `tsconfig`，仅选择 TypeScript 实现的 JR 动作不适用。

若用 `publishConfig` 覆盖导出，发布清单中选中的 TypeScript 源码路径须与作者清单的同名入口一致。

默认外置所有依赖。未传 `tsconfig` 时，按 `node_modules` 中的链接路径解析类型；[内联任一依赖](#选择入口和内联库)时改用真实路径。
传入项目内的相对路径（如 `tsconfig: ./tsconfig.build.json`）时，由该配置决定是否保留链接路径（`preserveSymlinks`）。

编译器读入的本地声明文件（如 `.d.ts`）须同时位于项目和 `rootDir` 内，才会按相对 `rootDir` 的路径复制到 `types/`。`node_modules` 中的声明不复制。
如果资源映射或 pnpm 已在同一路径放入声明，两份文件的内容必须完全一致。

声明生成与类型检查是两步。移开作者目录，在独立消费项目中导入所选模块、读取配套资源，再用 `tsc --noEmit` 核对公开类型。

### 在 Node 中调用构建插件

使用构建插件源码时，按需要的输出选择入口：

- **压缩包**：从 `@just-run/build/artifact` 导入 `artifact`，传入上例 `$builder.build` 下的参数。显式指定 `target: "pack"`，用 `entries.modules` 选子路径。
- **模块目录**：从 `@just-run/build/library` 导入 `buildLibrary`，用绝对路径指定源码目录 `directory` 和空的输出目录 `out`。这里 `entries` 直接填子路径数组，如 `["."]`。
  所选入口须直接指向 `.ts` 或 `.mts` 源码。调用方负责静态资源和归档。

## 检查包内文件与依赖

JR 用 `pnpm pack --dry-run` 按 `files` 和忽略规则选文件。交付 JR 入口时，确保包含 `jr.yaml`、实现及其相对导入、组合请求、外置 Schema 和引用的数据。

JR 按预演结果准备临时交付目录。若声明了 `files` 数组，JR 在副本中补入新生成的模块、类型声明和 [`resources`](resources.md#随项目交付资源) 路径。pnpm 从该目录生成最终包。包名、版本或文件列表与交付目录不符时，制包失败。

- **依赖**：JR 项目引用用包内相对清单路径或 `{package: 包名}`。
  将所选入口和子项目用到的运行库与插件包列入 `dependencies` 或 `optionalDependencies`，打包前安装。外置包由消费方安装。
- **入口**：`pack` 在临时副本中检查[模块与资源定位](resources.md#模块与资源定位)和导出。转换 JR 绑定时，在入口同目录生成 `.mjs` 并更新绑定，保留可挂载的命令树。TypeScript 库的模块输出位置可能改变。
- **包内清单**：根项目和子项目随包交付的 JR 清单都须能在包内解析和展开。结果要与选择入口、转换模块后核对过的交付声明一致。
  即使根清单没改，也不能引用子项目已移除的 `commands`。若报超限，检查子项目为片段挂载保留的 `defs` 和展开后的声明是否重复存放大段数据。
- **命令片段**：展开后的清单正文不含 `defs`。用 [`别名#/defs/...`](../../../docs/composition/commands.md#选择挂载范围) 挂载时，JR 沿保留的本地项目绑定逐层查找片段，按命令语法另行展开并核对交付前后的调用声明。
  未挂载的定义仍须能展开并读到引用的数据文件，但不保证可供下游挂载。
- **附加数据**：交付的 `jr.yaml` 保留顶层和所选入口的附加数据，包括与模块路径同值的普通字符串。自定义导出组完整保留，打包前移出凭据。
- **开发内容**：根和子项目的交付清单移除顶层 `commands` 和未选入的 `dev: true` 绑定。作者请求及资料是否随包由 pnpm 文件规则和资源声明决定。

### 从包清单取值

`package.json` 只作 Node 包元数据时可以超过 1 MiB，需[从归档读取](#准备制包环境)时仍受 tar 缓冲上限约束。
若 `jr.yaml` 用 `version: ./package.json#/version` 取值，整份文件还须满足 [JR 数据文件的限制](../../dsl/docs/requests.md#文件格式)。

pnpm 归档时可能重排 JSON。若交付清单或挂载片段仍读取包根 `package.json`，JR 用归档中的实际字节重新展开并核对交付声明，通过后才写出目标 `.tgz`。

- **交付声明已改变**：例如，选取 Node 模块时，`exports` 可能从模块路径变成子路径表。此时交付清单中的 `module: ./package.json#/exports` 仍能展开，取到的却不再是路径，制包会失败。
  挂载片段的 `call` 引用同一字段也会失败。直接写实际交付的模块路径，或改用交付前后都指向该路径的指针。
- **数据文件读取超限**：即使版本号没变，归档中的原文也可能更大。可在 `jr.yaml` 直接写相同的精确版本，再核对其他引用。
  交付清单的 `defs` 中未用的定义也可能读取该文件；顶层的 `extra: ./package.json#/version` 则只是文本。

[写回源码版本](versions.md#选择文件和字段)另有大小限制。

## 让消费方选择是否安装回调插件

在提供方[标记可选包绑定](../../../docs/composition/manifest.md#可选包依赖)，并在其 `package.json` 中将包列入 `optionalDependencies`。包保留这项外部依赖，由消费方选择是否安装。独立命令则由作者在[构建时选择回调](composition.md#选择可选回调的交付方式)。

打包时，固定请求可以在[回调位置](../../actions/docs/binding.md#回调参数)引用同一项目直接声明的缺席可选包。跨项目间接引用、直接调用、普通槽位调用和命令挂载仍须解析到实现。

## 选择入口和内联库

[构建动作](artifacts.md#在请求中选择构建目标)的 `target: pack` 默认交付全部入口，外置 Node 包。要定制交付范围：

- **选开发绑定**：`bindings: {别名: include}` 将根项目的开发绑定选入交付，移除副本中的 `dev`。
  必需路径引用了被排除的绑定时，选入该绑定或调整入口。Node 项目包仍须按上面的依赖规则声明并安装。
- **选入口**：`entries` 只裁剪根项目的公开入口和绑定，保留 `package.json` 中的其他依赖。所选命令树和固定请求用到的内部动作、槽位及回调照常随包。
- **动态调用**：若动作名在运行时构造，或回调由使用方传入，省略 `entries` 或把目标也选为公开动作。
- **整组挂载**：例如根项目在 `exports.cli` 用 `$merge: [lib#cli]` 转导 `one` 和 `two`。指定 `entries: {cli: [one]}` 后，包根只公开 `one`，其命令树内部的整组挂载仍完整保留。
- **交付子项目**：包内相对清单引用按完整子项目交付。挂载其源码片段时还会检查片段的目标；需要转换片段目标时，改挂子项目的公开命令树，或使用 Node 可直接加载的模块。
- **选内联库**：`packages` 按 `dependencies` 或 `optionalDependencies` 中的包名指定 `inline` 或 `external`。

  如果公开类型引用了内联包，在 `tsconfig` 的 `files` 或 `include` 中纳入对应的 TypeScript 源码，`rootDir` 要覆盖这些文件。
  构建器把声明中对该包及其子路径的引用改为包内相对路径。如果只能取得预生成的声明，选择 `external`。

  内联库从制品的外部依赖中移除，包括同名的 `peerDependencies` 和 `peerDependenciesMeta` 条目。
  `{package: 包名}` 的 JR 项目引用须外置。如果内联会改变库的外部导入位置或 `require.resolve()` 的路径，也选 `external`。

## 临时指定版本与跟随依赖

用 [`target: pack`](artifacts.md#从源码构建或制包) 制包时，分别选择要改变的版本：

- `version` 指定根插件的精确试版号。包内 `package.json`、根 `jr.yaml`、根资源生成动作、默认文件名和返回版本一起采用它。子项目各自定版。省略时，包版本按作者的 `package.json`，JR 版本按清单解析。
- `dependencies` 按 `dependencies` 或 `optionalDependencies` 中的直接包名指定精确版本。
  作者项目须已安装同名同版的包（含构建标识），`link:` 来源也一样。缺包或版本不符时制包失败。
  外置依赖在包内改为该精确版本，内联库仍从运行依赖中移除。

这两个参数只影响本次交付副本。要更新源码声明，用[版本动作](versions.md)；其中的 `dependencies` 按包名列出待改的文件。

例如，只固定依赖、保留插件版本。在已绑定 `builder` 的工具项目中，将[笔记示例](../../../examples/command-tree/jr.yaml)所在目录复制为 `./plugin`，再创建两个文件：

- `lib/package.json`：`{"name":"demo-lib","version":"1.3.0"}`。
- `plugin/package.json`：`{"name":"notebook","version":"1.0.0","dependencies":{"demo-lib":"link:../lib"}}`。

在 `plugin/` 执行 `pnpm install --offline --ignore-scripts` 建立本地依赖链接。
回到工具项目，将以下请求保存为 `pack-notes.yaml`，执行 `global-jr run pack-notes.yaml`：

```yaml
run:
  $builder.build:
    target: pack
    directory: ./plugin
    out: ./notebook.tgz
    dependencies: {demo-lib: "1.3.0"}
```

用 `tar -xOf ./notebook.tgz package/package.json` 核对 `version` 仍为 `1.0.0`、`dependencies.demo-lib` 为 `1.3.0`。
此例只核对包声明；实际交付时使用方还需能取得该精确版本。

## 打包与验收

1. 在受信的作者目录[恢复依赖](../../install/docs/dependencies.md#恢复已有依赖)，再执行 `global-jr pack ../tool.tgz`。省略输出路径时写入 `dist/`，返回的 `file` 是压缩包路径。已有同名包时另选新路径。
2. 把包放在使用方目录旁，按[本地压缩包接入要求](../../install/docs/dependencies.md#直接使用源码和包)准备系统 tar。在使用方执行 `global-jr add ../tool.tgz --in .`，用 `global-jr deps --in .` 查看[依赖别名](../../../docs/composition/exports.md#包依赖与默认动作)。保留本地压缩包，供日后按锁恢复。
3. 在没有作者目录的环境复跑挂载后的帮助、命令、请求和资源读取。见[同一项目从源码切换到包](../../../examples/plugin-package.md#从源码联调到插件包)。

要区分原包导出名和挂载后的命令名，用[依赖别名和命令路径](../../manager/docs/query.md#区分提供方和使用方)分别查询。
