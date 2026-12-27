# Design

作者显式同步，四个 Kit 继续从各自目录加载 `./python.mjs`。

## Context

五份文件逐字节相同。Audio、Image、Video 的 `actions.mjs` 和 [Plot 入口](../../plugins/extensions/plot-kit/plot.mjs)都导入 `pythonAction`。
四个包都把 `python.mjs` 列入 `files`，依赖 `yaml` 和 `@just-run/settings`。
源码工作区将 Settings [链接到仓库内](../../plugins/extensions/image-kit/pnpm-workspace.yaml)。

[单次入口](../../plugins/native-process/python.mjs)解析命令文档、收发进程数据。各 Kit 选择脚本、业务参数和回调。
[复用会话](../../plugins/native-process/index.ts)通过 `command` 和 `bindPython` 显式接入，单次运行不依赖它。

## Goals / Non-Goals

消除手工逐份更新，保持[各工具独立选装](../../docs/records/decisions/261219-share-media-presets-across-entry-points.md)。
不把业务差异移入核心，不同步 Pick Board。

## Decisions

### Intended Change

根目录提供 `bun run sync:media-python`，由 `scripts/sync-media-python.ts` 执行：

1. 写前核对源和四个固定目标。路径缺失、链接异常或非普通文件时，点名退出，不改任何副本。
2. 只读一次源文件，逐字节比较，只更新并报告有差异的目标。安装、测试、制包和运行不隐式同步。

只在[制包时生成](../../plugins/build/docs/resources.md)会让源码导入缺文件，资源映射也不能直接指向项目外。
[当前私有包](../../plugins/native-process/package.json)未导出适配器。即便制品内联共享包，源码也要另行供包并解决 `yaml` 解析。

### Resulting Impacts

- 一致性测试独立列出四个目标，防止脚本漏列时检查也漏掉。[测量入口](../../plugins/native-process/benchmarks/native-media.ts)保留运行前核对；日常同步不需要 FFmpeg。
- [插件包](../../plugins/build/docs/package.md#打包与验收)检查文件、挂载和动作。
- [独立命令](../../plugins/build/docs/artifacts.md#分发命令树)连同资源验证运行结果，不要求单列适配器文件。

## Risks / Trade-offs

跳过检查仍可能把旧副本打进包。同步前先核对副本上的独立改动；确需差异时，先看能否由 Kit 参数或包装函数表达。

## Open Questions

无。

## 验收记录

Linux x64，Node 26.8.2、24.18.0，Bun 1.4.4，pnpm 11.9.0，Python 3.12.14 与同版 Settings 0.3.0。只使用临时项目和本地制品。

- 五份文件字节相同。临时修改源文件后 `bun run sync:media-python` 更新四个目标，重跑零写入。缺失、软链接、硬链接和非普通文件均在写前拒绝。
  Plot 单独漂移时检查和测量点名且不回写，修复后 `node --test tests/integrations/media-settings.test.ts` 11 项通过。
- 改前和改后，按声明准备的独立源码、`global-jr pack` 后离线安装的插件包、`global-jr build` 后移位的独立命令均通过。核对实际依赖与本地适配器，交付后移开作者目录。
  `audio tracks` 读到 8000 Hz，`image measure` 在原点读到红色，`video frames` 第 0 帧为 0 秒，`plot render` 输出有效 PNG。
  12 组重复键均在启动解释器前拒绝，合法输入搭配不存在的解释器才报解释器错误。
- `bun run just-run measure-native-process` 每个 Kit 三次调用分别启动 3 次和 1 次。临时 Git 项目只改同步脚本即选中 integrations。
  `bun run gate --scope integrations` 12 项通过。未改四个 Kit 副本、资源映射或构建流程。未验证 Windows。
- 维护方式见 Native Process 的[说明](../../plugins/native-process/docs/python.md#维护单次入口)，取舍见[本地副本决策](../../docs/records/decisions/261227-keep-media-adapters-local.md)。
