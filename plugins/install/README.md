# 为指定项目管理依赖

先确定**使用方**（哪个项目要用工具），再选**目标**（要处理哪个依赖）。查看现状无需安装，在使用方根目录用 [`global-jr deps --in .`](../manager/docs/query.md#读取查询结果) 查直接依赖。

## 获得写入授权后选入口

确认依赖来源、联网权限、允许改动的声明、锁、模块和缓存。涉及 pnpm 时还要核对[工作区共享范围](docs/dependencies.md#pnpm-与工作区)。

- **终端**：用默认的 [`global-jr`](../launcher/README.md#临时使用两个命令) 运行下表中的命令。加 `--in` 指定[使用方目录](docs/dependencies.md#选择使用方)，省略它就管理全局环境。
- **JR 请求**：按 Manager 的[写入规则](../manager/README.md#指定写入目标)显式传 `in` 或 `global: true`。要读取结果接着做下一步，见[组合管理动作](../../docs/composition/tools.md#在请求中组合管理动作)。
- **Node**：从 `@just-run/install` 导入 [`manageDependencies`](#从-node-管理依赖)，传使用方清单路径。**省略清单会操作全局环境**。

## 按目标核对效果

| 想做什么 | 在使用方根目录运行 | 需要核对 |
| --- | --- | --- |
| [恢复已声明的依赖](docs/dependencies.md#恢复已有依赖) | `global-jr install --in .` | 需要保留原锁时加 `--frozen-lockfile`，仍可下载和写入模块 |
| [接入目录或包](docs/dependencies.md#直接使用源码和包) | `global-jr add ../tool --in .` | 纯 JR 目录引用源码；有 `package.json` 的目录交给 pnpm |
| [先备齐发行制品](docs/releases.md#预取发行版) | `global-jr install stamp --source local --in .` | 发行版只预取。换成包别名时不能带 `--source`，且可能换版 |
| [启用发行版](docs/releases.md#指定发行清单) | `global-jr use ./feed/jr.yaml --in .` | 写入声明和锁；也可按发行名选源 |
| [按原声明换版](docs/releases.md#持久切换) | `global-jr update stamp --in .` | 省略别名会更新全部依赖，含 pnpm 包 |
| [移除绑定](docs/dependencies.md#移除依赖与处理失败) | `global-jr remove stamp --in .` | 先查仍在使用它的命令、请求和服务 |

**不要用 `install .` 代替 `install --in .`**。`install` 和 `use` 把位置参数中的目录当作[待构建的作者项目](docs/releases.md#从作者目录安装)，会在本机发布。只对获准执行的受信源码这样做。

**[为全局别名更换发行源](docs/releases.md#更换发行源)**：`global-jr switch-source` 只管理当前 `JR_HOME`，不接受 `--in`。先核对别名、发行名和显式声明的来源，再准备候选。

按来源[核对安装结果](docs/dependencies.md#核对安装结果)。全局启用后要直接输入命令名，另行[部署命令链接](docs/commands.md)；创建链接和修改 PATH 分别授权。

## 先在内存里试改声明

将 `@just-run/install` 链接到[同版源码](../../docs/development/setup.md#单独消费源码入口)，按各包的锁准备依赖。在 `plugins/install/` 用 Node.js 24.18+ 运行：

```sh
node --input-type=module <<'JS'
import { resolve } from "node:path";
import { manifestState } from "@just-run/install/state";

const state = await manifestState(resolve("app/jr.yaml"), "plugins: {}\n");
state.change("marker", { release: "stamp", version: "^1.2.0" });
console.log((await state.render()).next);
JS
```

输出的 YAML 里，`plugins.marker` 指向发行名 `stamp`，版本范围是 `^1.2.0`。`manifestState` 的第二个参数提供清单原文，示例无需创建文件。这只预览声明变更，不查发行源，也不安装依赖。

## 从 Node 管理依赖

手动链接主入口时，确保 Declarations 能解析 `@just-run/cli`，CLI 能解析 `@just-run/contracts`。

`manageDependencies(command, args, location)` 返回操作结果，失败抛错。用 `location` 区分两种写入范围：

- **项目**：传清单路径或 `{ consumerManifest: 路径 }`。`install`、`add`、`use`、`update`、`remove` 按清单所在目录定位锁和包。
  同目录换清单名仍共用这些文件。目录是 `JR_HOME` 或无法核实时，在构建、下载、调用 pnpm 或写入前拒绝。
- **全局**：获准改动该 `JR_HOME` 后，省略第三个参数或只传其他选项。原来显式传全局清单的调用也要改用这种形式。
  例如 `await manageDependencies("remove", { target: "stamp" })` 会[移除全局绑定及其受管链接](docs/dependencies.md#移除依赖与处理失败)。

例如，已获准在 `app/` 按锁恢复依赖时，从它的上一级调用：

```js
import { resolve } from "node:path";
import { manageDependencies } from "@just-run/install";

const consumerManifest = resolve("app/jr.yaml");
const result = await manageDependencies("install", { frozenLockfile: true }, { consumerManifest });
console.log(result.manifests);
```

`install`、`add`、`use`、`update`、`remove` 用 `args.target` 传位置参数。无目标、无选项也要传 `{}`。
`args` 的 `source`、`frozenLockfile`、`latest` 分别对应 `--source`、`--frozen-lockfile`、`--latest`。

按需要在 `location` 中补充：

- `resources`：含 `packages/bundled.json` 的完整 JR 资源目录，供 [pnpm 使用随版包](docs/dependencies.md#pnpm-与工作区)。
- `buildAuthor`：从作者目录安装时必须提供的异步函数，接收作者清单路径、构建目录、发行目录，返回 `{ version, manifest }`。可用同版 `@just-run/build/author` 的 `buildAuthor`。
- `launcherEntry`：为源码或包[创建命令链接](docs/commands.md#从请求或-node-宿主管理链接)时必填，指定能全局分派的 JR 启动文件。`link` 和 `unlink` 只作用于全局，不接受使用方清单。

### 从 Node 更换全局发行源

先按[换源指南](docs/releases.md#更换发行源)核对全局别名、显式来源和锁。调用 `manageDependencies("switch-source", args)`，不传使用方清单：

1. 准备：`{alias: "engine", prepare: "just-run@0.4.0", source: "mirror"}`。`engine` 是全局别名，`just-run` 是发行名。
   按地址准备则传 `prepare: "./mirror/just-run/jr.yaml"`，省略 `source`。
2. 只读预览：`{alias: "engine", candidate, projects: ["./app"]}`，用上一步的 `candidate`。切回时用 `rollback` 代替 `candidate`。
   可选的 `projects` 仅用于核对，相对路径从调用时的工作目录算起。
3. [核对影响](docs/releases.md#准备候选与只读预览)并获准后，原样重传预览参数，加 `confirm: token`。换源和切回各用本次预览的 `token`。
