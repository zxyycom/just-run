# 构建、制包与离线交付

在终端用 `global-jr`，要把结果交给下一步则在请求里调用动作。完整安装目录的 `plugins/build/jr.yaml` 只提供动作，命令由 JR 主入口提供。

## 核对动作来源和项目版本

准备 Node.js 24.18+，在安装根[定义会话命令](../../docs/installation/start.md#临时使用两个命令)。运行 `global-jr check`，用返回的 `readme` 所在目录替换下方的 `/安装根`。

在安装目录外新建一个空目录，进入该目录，写入 `jr.yaml`。直接引用安装版清单，让它能找到同版的 `plugins/tool-actions.mjs`：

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

第一条应显示 `name: builder.build`、`provider: jr-builder`。第二条回执首项的 `result.version` 应为 `1.2.3`。要同时核对多个组件，见[版本联动](../../docs/distribution/versions.md)。

## 选择交付方式

只构建受信项目。`build`、`pack`、`publish` 命令优先执行当前项目的同名作者请求，`bundle` 只在指定 `--in` 时查该项目的请求。下表列出默认行为，动作直接使用内置实现。

| 要交付什么 | 命令 | 请求中的动作 |
| --- | --- | --- |
| [独立命令和资源](../../docs/distribution/build.md#分发命令树)（需 Bun） | `global-jr build [out]` | `$builder.build`，默认目标为 `build` |
| [可组合的插件包或 Node 库](../../docs/distribution/package.md)（需 pnpm、tar，编译时需 Bun） | `global-jr pack [out]` | `$builder.build`，设 `target: pack` |
| [本地发行源](../../docs/distribution/build.md#写入本地发行源) | 构建后运行 `global-jr publish [dir] [feed]` | `$builder.publish`，用 `dir` 指定制品目录 |
| [JR 或已锁定应用的离线安装包](../../docs/installation/directory.md#制作应用包) | `global-jr bundle <out> --jr <jr> [--in <目录>] [--config <config>]` | `$builder.build`，设 `target: bundle`，传入 `out` 和 `jr` |

构建和发布动作中用 `directory` 指定源码目录。只打包 JR 时，省略 `--in` 和 `--config`，动作也省略 `directory` 和 `config`。

**制作离线包需要含 `build.json` 的完整 JR 构建目录**，不能把安装目录传给 `--jr` 或动作的 `jr`。

[`$builder.build` 的返回值](../../docs/distribution/build.md#在请求中选择构建目标)中，`path` 指向独立构建目录或打包文件。构建前可用 [`$builder.imports`](../../docs/distribution/imports.md) 查模块导入，交付前用 [`$builder.checksums`](../../docs/distribution/build.md#生成和复核附件摘要) 生成或核对摘要。

## 仅限源码开发

安装版动作来自源码 `plugins/distribution/jr.yaml`。这份源码清单还提供命令树。源码 `plugins/build/jr.yaml` 中的 `build` 动作只支持 `build` 和 `pack`。

Node 调用方链接同版源码包 `@just-run/distribution` 并恢复各包依赖。从包根导入 `artifact` 或 `parseArtifact`：

- `await artifact(input)` 执行与 `$builder.build` 相同的目标，包括 `bundle`。
- `parseArtifact(input)` 只检查和整理参数，不读取或生成制品。
