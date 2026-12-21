# 交付可组合的插件包

准备 [pnpm 11.9.0](../installation/dependencies.md#pnpm-与工作区)、Bun 和 tar。项目根需要有带包名和精确版本的 `package.json` 及提供公开入口的 [`jr.yaml`](../projects/create.md)。包版本取自 `package.json`；要让 JR 也报告同一版本，在 `jr.yaml` 写 `version: ./package.json#/version`。

插件包保留可组合的命令树。要给用户一条可直接运行的 Node 命令，改用[独立构建](build.md#分发命令树)。

## 检查包内文件与依赖

- pnpm 先按 `files` 和忽略规则选文件。包含 `jr.yaml`、实现及其相对导入、组合请求、外置 Schema 和引用的数据。生成或重排资料用 [`resources`](resources.md#随项目交付资源)。有 `publishConfig.directory` 时，进入实际交付项目打包。
- JR 项目依赖用包内相对清单路径或 `{package: 包名}`，不能引用作者机器上的相邻项目或 JR 发行源。运行库和引用的包须已安装并列入 `dependencies` 或 `optionalDependencies`；只有开发或对等依赖声明不够。`.tgz` 不包含这些外部依赖的安装结果。
- 用 JS/TS 模块或 YAML 请求作为入口，核对[模块与资源定位](resources.md#模块与资源定位)。`pack` 在临时副本中检查引用和导出，保留命令树；需要转换时（如包内 TypeScript）在入口同目录生成 `.mjs` 并改写副本中的绑定。

## 打包与验收

1. 在受信的作者目录[恢复依赖](../installation/dependencies.md#恢复已有依赖)，再执行 `global-jr pack ../tool.tgz`。省略输出路径时写入 `dist/`，返回的 `file` 是压缩包路径。已有同名包时另选新路径。
2. 把包放在使用方目录旁，在使用方执行 `global-jr add ../tool.tgz --project .`。用 `global-jr project list --project .` 查看[依赖别名](../projects/create.md#包依赖与默认动作)。保留本地压缩包，供日后按锁恢复。
3. 在没有作者目录的环境复跑挂载后的帮助、命令、请求和资源读取。见[同一项目从源码切换到包](../../examples/plugin-package.md#从源码联调到插件包)。

要区分原包导出名和挂载后的命令名，用[依赖别名和命令路径](../../plugins/README.md#区分提供方和使用方)分别查询。
