# 构建、制包与离线交付

在终端用 `global-jr` 构建。要把制品路径交给下一步，在请求里调用 [`jr-builder` 的动作](#核对动作来源和项目版本)。

## 选择交付方式

还在改代码时，可以先[引用源码目录联调](../install/docs/dependencies.md#直接使用源码和包)。下表列出内置行为，动作使用[工具项目中的别名 `builder`](#核对动作来源和项目版本)。

| 接收方要做什么 | 作者在终端执行 | 请求中的动作 |
| --- | --- | --- |
| 用 Node 直接运行[独立命令](../build/docs/artifacts.md#分发命令树)，无需安装 JR | `global-jr build [out]`，需 Bun | `$builder.build`，默认目标为 `build` |
| 通过[插件包](../build/docs/package.md)重新挂载命令树、组合动作，或在 Node 中[导入库](../build/docs/package.md#交付-node-库) | `global-jr pack [out]`，先[准备 pnpm 和所需工具](../build/docs/package.md#准备制包环境) | `$builder.build`，设 `target: pack` |
| 从 [JR 发行源](../build/docs/artifacts.md#构建与发布)选版，使用公开动作、独立命令或服务入口 | `build` 后执行 `global-jr publish [dir] [feed]` | [`$builder.publish`](../build/docs/artifacts.md#写入本地发行源)，用 `dir` 指定制品目录 |
| 在兼容的目标机[离线安装 JR 或已锁定的应用](../delivery/docs/directory.md#制作应用包) | `global-jr bundle <out> --jr <jr> [--in <目录>] [--config <config>]` | `$builder.build`，设 `target: bundle`，传入 `out` 和 `jr` |

只处理受信项目。`build`、`pack`、`publish` 优先执行当前项目的[同名作者请求](../build/docs/artifacts.md#作者请求与内置实现)。动作直接用内置实现。[`$builder.build`](../build/docs/artifacts.md#在请求中选择构建目标) 返回的 `path` 指向制品目录或打包文件。

### 用已有制品制作离线包

`bundle` 只在指定 `--in` 时查该目录的 `commands.bundle`。`--jr` 或动作的 `jr` 必须指向含 `build.json` 的完整 JR 构建目录，不能用安装目录。`out` 指定输出文件。

- 只打包 JR 时，省略 `--in` 和 `--config`，动作也省略 `directory`、`config` 和 `bindings`。
- 打包应用时，用 `--in` 或动作的 `directory` 指定应用根目录。`config` 相对该目录。按项目锁[准备生产依赖](../delivery/docs/directory.md#准备生产依赖)，动作可用 `bindings` 核对交付选择。

## 核对动作来源和项目版本

准备 Node.js 24.18+，新建空目录作为工具项目。按手里的 JR 选择 `builder` 的来源：

- **完整安装**：工具项目放在安装目录外。在安装根[定义会话命令](../launcher/README.md#临时使用两个命令)，用 `global-jr check` 返回的 `readme` 所在目录替换下例的 `/安装根`。这份清单只提供动作，须保留与 `plugins/tool-actions.mjs` 的相对位置。
- **普通 Node 包**：在工具项目中准备 `package.json`，[安装并使用本地入口](../../docs/composition/tools.md#使用项目安装的-jr)。将下例的整行 `builder` 换成[普通包中的构建绑定](../../docs/composition/tools.md#绑定普通-node-包中的工具动作)。

进入工具项目，写入 `jr.yaml`：

```yaml
version: 1.2.3
plugins:
  builder: /安装根/plugins/build/jr.yaml
```

在同一目录将以下请求保存为 `version.yaml`：

```yaml
run: {$builder.version: {directory: .}}
```

先查构建动作，再读取当前项目的版本：

```sh
global-jr show build --from builder --kind action --in .
global-jr run version.yaml
```

第一条应显示 `name: builder.build`、`provider: jr-builder`。第二条回执首项的 `result.version` 应为 `1.2.3`。要同时核对多个组件，见[版本联动](../build/docs/versions.md)。

构建前可用 [`$builder.imports`](../build/docs/imports.md) 查模块导入，交付前用 [`$builder.checksums`](../build/docs/artifacts.md#生成和复核附件摘要) 生成或核对附件摘要。

## 仅限源码开发

普通构建和制包可单用 [Build](../build/README.md#在-node-中只构建一条命令)。要复用本页的全部命令和动作，用源码 `plugins/distribution/jr.yaml`（`jr-builder`）。
保留相邻的 `build/` 目录，清单从 `../build/jr.yaml`（`jr-build`）挂载 `build`、`pack` 和 `publish`。

Node 调用方链接[同版源码包](../../docs/development/setup.md#单独消费源码入口) `@just-run/distribution`，按各包的锁恢复依赖，补齐 Build 所需的链接。在能解析该包的目录用 Node.js 24.18+ 试选目标：

```js
import { parseArtifact } from "@just-run/distribution";

console.log(parseArtifact({ directory: "." }).target); // build
console.log(parseArtifact({ target: "bundle", jr: "./dist", out: "./offline.mjs" }).target); // bundle
```

`parseArtifact` 只检查参数，不读取或生成制品。去掉第二例的 `jr` 会报错。
要执行内置目标，从同一入口导入 `artifact`，调用 `await artifact(input)`。只有执行 `bundle` 才加载生产依赖 `@just-run/delivery`。

分派命令树时，Local 要能解析 `@just-run/cli`。
执行 [`commands.bundle`](#用已有制品制作离线包) 时，由 Distribution 调用 `@just-run/local/requests`，DSL 须能解析 `@just-run/execution/policy`。
