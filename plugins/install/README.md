# 为指定项目管理依赖

要恢复依赖、接入源码或包、启用发行版，先分清**写给谁**和**改哪个依赖**。只想查现状，在使用方根目录运行 [`global-jr deps --in .`](../../docs/plugins/query.md#读取查询结果)，按别名核对来源和版本。

## 先在内存里试改声明

将 `@just-run/install` 链接到[同版源码](../../docs/development/guide.md#单独消费源码入口)，按各包的锁准备依赖。在 `plugins/install/` 用 Node.js 24.18+ 运行：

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

## 获得写入授权后选入口

先确认使用方、依赖来源、允许改动的声明、锁和缓存。涉及包时还要确认 [pnpm 工作区](../pnpm/README.md)的写入范围。全局环境和[命令链接](../../docs/installation/commands.md#从请求或-node-宿主管理链接)需单独授权。

- **终端**：[默认管理命令](../../docs/installation/start.md#安装项目)用 `--in` 指定使用方目录。`global-jr` 省略它就管理全局环境。
- **JR 请求**：绑定[管理动作](../../docs/installation/start.md#指定写入目标)。`install`、`add`、`use`、`update`、`remove` 必须给出 `in` 目录或 `global: true`，二选一。
- **Node**：`@just-run/install` 导出 `manageDependencies(command, args, location)`。
  `location` 传使用方清单路径或含 `consumerManifest` 的选项对象。**省略清单会操作全局环境**。

手动链接主入口时，确保 Declarations 能解析 `@just-run/cli`，CLI 能解析 `@just-run/contracts`。

## 按目标核对效果

`args.target` 选依赖，不选使用方。省略它时，`install` 恢复已有依赖，`update` 更新全部依赖。冻结锁的恢复仍可下载和写入模块。

`install` 指定 JR 发行名时只[预取](../../docs/installation/releases.md#预取发行版)，返回的 `manifests` 列出备好的清单，启用另用 `use`。指定包别名时则可能直接换版。

若目标是[作者目录](../../docs/installation/releases.md#从作者目录安装)，`install` 和 `use` 会执行构建和本机发布。先确认代码可信且获准执行；直接从 Node 调用时还须提供 `location.buildAuthor`。

用 `add` 接入源码或包后，核对结果中的 `file` 和 `tools` 里的别名。普通 Node 库看 `packages`，不要求有 JR 入口。
