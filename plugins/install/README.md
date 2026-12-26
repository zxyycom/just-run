# 为指定项目管理依赖

先选[使用方](dependencies.md#选择使用方)，再决定要改哪个依赖。只想查现状，在使用方根目录运行 [`global-jr deps --in .`](../manager/query.md#读取查询结果)，按别名核对来源和版本。

- **已有项目缺依赖**：[按声明和锁恢复](dependencies.md#恢复已有依赖)。冻结锁仍可下载和写入模块。
- **新增工具**：跟随本地修改或交给 pnpm 管理，用 [`add` 接入源码或包](dependencies.md#直接使用源码和包)。要从 JR 发行源选版，用 [`install` 预取或 `use` 启用](releases.md)。
- **全局启用后直接输入命令名**：[部署命令链接](commands.md#管理独立命令)。命令链接和 PATH 需分别授权。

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

## 获得写入授权后选入口

先确认使用方、依赖来源、允许改动的声明、锁和缓存。涉及包时还要确认 [pnpm 工作区](../pnpm/README.md)的写入范围。

- **终端**：`global-jr` 用 `--in` 指定使用方目录，省略它就管理全局环境。
- **JR 请求**：给[依赖管理动作](../manager/README.md#指定写入目标)显式传入 `in` 或 `global: true`，没有默认写入目标。
- **Node**：`@just-run/install` 导出 `manageDependencies(command, args, location)`。
  `location` 传使用方清单路径或含 `consumerManifest` 的选项对象。**省略清单会操作全局环境**。

手动链接主入口时，确保 Declarations 能解析 `@just-run/cli`，CLI 能解析 `@just-run/contracts`。

## 按目标核对效果

`args.target` 选依赖，不选使用方。省略它时，`install` 恢复已有依赖，`update` [更新全部依赖](releases.md#持久切换)。`install` 指定包别名时可能直接换版。

若目标是[作者目录](releases.md#从作者目录安装)，`install` 和 `use` 会执行构建和本机发布。先确认代码可信且获准执行；直接从 Node 调用时还须提供 `location.buildAuthor`。

按来源[核对返回结果](dependencies.md#核对安装结果)。要用 Node 创建或撤销命令链接，另看 [`launcherEntry` 的用法](commands.md#从请求或-node-宿主管理链接)。
