# 准备 JR 源码环境

开发 JR 时，在仓库根目录[恢复主线依赖](#从本仓运行)，再按需[追加独立插件](#维护独立插件)。在其他项目里只用一个源码入口时，先[按用途找插件](../../plugins/README.md)，再[恢复该入口的依赖](#单独消费源码入口)。

## 从本仓运行

准备 [Node.js 24.18+](../../package.json)、pnpm 11.9.0 和 Bun。pnpm 按锁文件恢复依赖，Bun 运行仓库脚本。首次获取源码时一并检出调度内核：

```sh
git clone --recurse-submodules https://github.com/zxyycom/just-run.git
cd just-run
```

已有检出或切换版本后，在保留子模块本地工作的前提下，用 `git submodule update --init --recursive` 对齐 `vendor/scheduler-core`。完整开发环境需要内核文件；[单独验收内核](../testing/scheduling.md#何时另验内核)按改动选择。

```sh
bun run setup:dev
bun run just-run check
bun run just-run --help
```

[`setup:dev`](../../scripts/setup-development.ts) 先恢复根包，再依次准备[默认开发清单](../../scripts/dev-plugins.json)中的插件。根包的 `link:` 只连接源码目录，不替插件安装依赖。清单服务于主线构建、测试和基准，不决定[随 JR 交付的内容](../architecture/assembly.md#核对随版内容)。

`check` 应返回 `ok: true`，`entry` 指向本仓的[源码入口](../../plugins/launcher/main.ts)；`--help` 应列出 JR 命令。

要换目录试源码，在仓库根按[临时使用两个命令](../../plugins/launcher/README.md#临时使用两个命令)定义会话函数，把第一行的 `just-run.min.mjs` 换成 `plugins/launcher/main.ts`。

进入 `examples/command-tree/`，用 `jr notes --help` 看项目命令，用 `global-jr check` 核对入口仍指向本仓。

准备好环境后，按[测试策略](../testing/strategy.md#选择检查)选择检查，或[独立构建 JR](build.md#独立构建-just-run)。

## 维护独立插件

对[默认清单](../../scripts/dev-plugins.json)外的插件，在主线环境上按相对 `plugins/` 的包目录名追加。`setup:plugin` 不会先恢复主线。运行前检查插件的开发脚本，只对受信源码执行。例如：

```sh
bun run setup:plugin extensions/system-one
bun run gate --plugin extensions/system-one
```

两种准备命令都按[插件的依赖声明](../../scripts/dev-plugins.ts)检查锁文件。声明了依赖（含开发、可选或 peer 依赖）的插件须提供 `pnpm-lock.yaml`。

准备时先显式运行插件的 `setup:dev`（如有），有锁再执行 `pnpm install --frozen-lockfile --ignore-scripts`。
没有 `pnpm-workspace.yaml` 的目录使用 `--ignore-workspace`。

`gate --plugin` 在主线检查之外追加该插件的类型检查和目录内的 `*.test.ts`、`*.test.mjs`，可重复传入。清单外插件有改动但未点名时，门禁只提示补验。

`gate --plugin` 和 `check --plugin` 缺少必需依赖（含必需的 peer 依赖）时会失败，不会隐式安装。合入前按[专项验证](../testing/integrations.md#独立插件与统计库)补验交付边界。

### 准备 System One 的 review 示例

System One 另需 tar。[准备脚本](../../scripts/setup-system-one.ts)先恢复 Magpie 依赖，只打包 [review 示例](../../plugins/extensions/system-one/examples/system-one-composition.md#从源码打包和试跑完整示例)要用的 JR 动作 `native`。
核对包名和动作后，将开发包解到 `plugins/extensions/magpie/.local/system-one/`。

重跑只替换带开发标记且内容未改的目录。遇到未受管内容或遗留的 `system-one.previous` 备份，先核对并移到安全位置。

[源码工作区](../../plugins/extensions/system-one/pnpm-workspace.yaml)将 review 的 `@just-run/magpie` 链到该目录，将可选的 Settings 和 Metrics 链到本仓源码。消费项目按发布包声明的版本解析依赖，无需这些链接。

## 单独消费源码入口

使用 Node.js 24.18+，从所选插件 README 确认要导入的子路径及其前提。在完整检出中可直接用 `bun run setup:dev` 恢复主线开发链接。只复制一部分源码时，在仓库外的新目录中按以下方法准备：

1. **保留相对布局**。复制同版源码包和所需依赖，保留包清单和锁，不复制 `node_modules`。例如[服务包](../../plugins/service/package.json)用 `link:../paths` 连接相邻目录，代码从 `@just-run/paths` 导入。
2. **在各包内恢复依赖**。有独立锁的包按各自的锁安装；使用共享锁时在工作区根目录安装。可选依赖和可选 peer 也要按实际入口补齐，让**发起导入的包**能解析它们。
3. **在消费项目中链接并试跑**。用 `link:` 将包名指向准备好的目录，在消费项目安装依赖。按提供方 `package.json` 的 `exports` 导入，运行插件示例，核对返回值。

例如，[独立笔记命令](../../plugins/cli/examples/command-tree/standalone.md)只用 CLI 的命令树和终端输出，链接 CLI 源码即可，无需根依赖或调度内核。其他入口要区分两种情况：

- **选择哪份锁**：只用[地址客户端](../../plugins/service/remote/README.md)时，保留相邻依赖，在 `service/remote` 用 `--ignore-workspace` 按自己的锁安装。连服务端一起恢复时，用 [Service 工作区](../../plugins/service/pnpm-workspace.yaml)的共享锁。
- **是否只装生产依赖**：例如 [Actions](../../plugins/actions/README.md#在仓库外准备源码包) 只读声明时可用 `--prod`。要执行动作，Actions 还须能解析 `@just-run/execution`。源码用开发依赖提供这个可选 peer，在各包只装生产依赖不能恢复完整 JR。

升级已有调用方见[源码导入和参数](../releases/upgrade.md#更新源码导入和参数)。使用[已交付的库和插件包](../../plugins/build/docs/package.md)时按交付清单准备依赖，不把本仓链接带到目标机。

## 跨仓协作

提交场景或已有改动、回复使用方和判断能否关闭 Issue 或 PR，见[跨仓贡献指南](contributing.md)。业务项目日常使用稳定版；联调时用独立入口和 `JR_HOME` [试用开发制品](local-trial.md)，保留全局安装和项目锁定的版本。
