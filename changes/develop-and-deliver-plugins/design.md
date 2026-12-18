# Design

按依赖来源选择管理方式。JR 负责定位使用方和接入工具；包管理器负责解析、下载和锁定 Node 依赖。

## Context

现有 [JR 发行源](../../docs/records/decisions/261216-version-command-and-action-exports-together.md)允许先下载、后启用。[pnpm 代管的包](../../docs/records/decisions/261218-delegate-node-dependencies-to-pnpm.md)添加后即参与模块解析。两者都能接收名称和路径，单凭参数形状无法判断能否换版。见[实施前基线](baseline.md)。

## Goals / Non-Goals

用[第二个项目](../../docs/records/decisions/261218-design-for-the-next-consumer.md)检验组合和交付。协议动作只约定输入输出，命令可以预选发送方式，消费项目可以替换回调。业务分支留在 JS/TS。

本轮覆盖开发、引用、交付、安装和恢复。调度算法、发现性能、列表筛选与 Agent 脚本环境各自独立。

## Decisions

### Intended Change

#### 项目管理命令

下表是默认发行项目的实施目标。`global-jr` 从调用目录解析路径，默认管理全局环境。`install`、`add`、`update`、`remove` 可用 `--project` 指定使用方。

| 意图 | 入口 | 结果 |
| --- | --- | --- |
| 恢复 | `install` | 按目标环境的声明分别恢复依赖；冻结模式要求锁匹配且不改锁 |
| 添加 | `add tool@1.2.0` | 按 pnpm 规则添加依赖，接入包内公开入口并报告版本变化 |
| [联调](../../docs/records/decisions/261218-use-source-without-publishing.md) | `add .` | 引用受信源码目录；有 Node 包时使用目录依赖，纯 JR 项目直接引用清单 |
| 更新或移除 | `update tool`、`remove tool` | 按已绑定的来源操作，核对受影响的命令和链接 |
| 部署短命令 | `link <命令>`、`unlink <命令>` | 只管理全局 `JR_HOME/bin` 中对应启动入口。修改 PATH 由 `setup` 单独完成 |

目录引用不负责恢复作者的开发依赖。缺件时指出作者目录和 `global-jr install --project .`。项目命令保持[最近项目与显式全局隔离](../../docs/records/decisions/261217-select-command-environments-explicitly.md)。

#### 来源与操作范围

1. **先读 JR 绑定**。已有 `project`、版本范围、发行清单地址和 `--source` 按[发行源规则](../../docs/installation.md#默认目录与自定义源)处理。保留 `install <目标>` 只下载、`use` 启用和 `--version` 临时选版。已有作者目录安装脚本仍走原构建路径。
2. **新增包绑定**。使用方以 `plugins: {lib: {package: stamp}}` 引用直接依赖 `stamp` 根目录的 `jr.yaml`，通过 `$lib.echo` 调用。包名可含作用域；沿用已声明的别名，自动接入时用包名末段。缺少 JR 清单的普通库只交给包管理器。版本约束和解析结果只保存在包清单与包管理器锁中。
3. **按目标分派**。首次接入包用 `add`。无目标的 `install` 分别恢复两类依赖。带目标时先按 JR 别名定位：`package` 绑定交给 pnpm，JR 发行绑定或未绑定的名称沿用原下载行为。不同来源争用同一别名、显式来源冲突或归属不明时，在写入前停止，提示选择来源或别名。禁止将私有源缺项自动转查公共源。
4. **限定写入**。全局环境是 `JR_HOME` 下的本地项目。先核对管理器声明、工作区根、成员与锁文件；在工作区限定到目标成员。允许必要的共享锁和存储变动，保护其他成员的声明和已安装依赖。缺少兼容管理器、锁冲突或范围不明时提示处理方式，保留原配置。

#### 入口与契约

- [清单](../../docs/projects.md#项目清单)沿用 `exports.cli`、`exports.actions` 和 `defaultCli`。可选 `defaultAction` 只指向已公开的动作名。例如 `defaultAction: route` 让消费方可用 `$lib` 或 `$lib.route`。省略时只用具名入口；绑定时检查缺失与重名。
- [DSL 取完整字段值](../../docs/records/decisions/261218-respect-data-boundaries-in-manifests.md)。元数据可显式引用 `version: ./package.json#/version`，相对声明文件读取项目内 JSON/YAML；包内引用以包根为界。拒绝越界、循环或缺失。已有项目清单引用仍可指向相邻项目。
- `schema`、`resultSchema` 和回调契约允许整值引用，如 `schema: $/defs/request`。取到契约即停止 DSL 展开，内联、外置和生成的契约交给同一 Schema 插件，保留原生 `$ref`。普通值直接校验，槽位取用时校验实际结果，回调按实参与返回值校验。
- CLI 用 `input: file` 将单个必填路径或标准输入 `-` 解析为动作输入，普通字符串参数保持原义。按实际取用的动作声明补齐嵌套绑定；mini 包无法预知动态回调目标时，构建提示改用固定组合。

#### 两种交付

- `global-jr pack` 交付的[插件包](../../docs/records/decisions/261218-preserve-composition-in-plugin-packages.md)保留结构化命令树、公开动作、契约与配套资源。Node 项目用原生打包清单选文件，`resources` 处理映射和构建期生成。按提供方清单定位调用目标和运行依赖，必要时转换目标运行时无法直接加载的模块。
- `global-jr build` 从选定入口收集必需实现和资源，生成 mini 包。依赖无法自足时由构建报告具体原因。原有仅含模块的发行入口仍可直接执行；缺少树声明时明确提示不可挂载。

### Resulting Impacts

- 先读声明、检查冲突和还原条件，再执行依赖操作。切换前核对实际加载版本、命令和动作，失败恢复[原环境](baseline.md#升级与恢复)。保留[托管旧任务](../../workflows/project-host.ts)所需原件。
- 用工作区根互斥保护依赖快照、执行与恢复；拒绝无法确定写入边界的配置。构建前检查输出与所有提供方源码的位置，拒绝覆盖输入。默认独立构建对无法静态收集的运行依赖报错，自定义启动运行时自行负责它的动态加载。
- 诊断先给目标项目、实际来源、版本变化和调用示例；按需展开资源路径和参数来源。安装提示区分受管链接、持久 PATH 和当前终端。同步根清单、CLI 帮助、README、Skill 与安装和交付文档。

## Risks / Trade-offs

安装默认禁用第三方生命周期脚本和自定义钩子。逐个操作核对管理器支持的安全选项；无法保证边界时在变更前停止。查询和执行不触发隐式安装。安装资料应能从项目入口定位，不要求用户识别内容摘要。

## Open Questions

无。版本与工作区适用范围见[原生依赖行为](baseline.md#原生依赖行为)。
