# Design

JR 用普通项目清单组合命令，源码与构建器都按声明来源解析目标，调用时再执行所选分支。

## Context

[项目清单](../../docs/records/decisions/261217-describe-projects-through-manifests.md)描述依赖和公开入口。导出约定可见名称，不授予权限；能读声明不代表已装好依赖。[命令与动作随项目选版](../../docs/records/decisions/261216-version-command-and-action-exports-together.md)，各使用方保留自己的锁。

## Goals / Non-Goals

让 JR 与普通工具共用查看声明、查帮助、运行、构建和安装的路径。外部工具可读取或构建项目；外部仓迁移、搜索排序、远端发布和真实用户环境变更不在本计划内。

## Decisions

### Intended Change

- [区分声明与调用](../../docs/records/decisions/261217-separate-declaration-expansion-from-calls.md)。清单和请求共用 `$ref`、`$merge`；仅清单声明位置支持 `$/路径`。在命令目标处，`$count` 绑定动作，即便存在 `defs.count`。帮助、示例、选项默认值和 Schema 按字面保留。
- [组合 JR](../../docs/records/decisions/261217-compose-just-run-as-a-project.md)。[根清单](../../jr.yaml)声明作者请求 `build`、`publish`，直接绑定 `check`、`skill`，并挂载[项目管理](../../plugins/just-run/project/jr.yaml)、[构建发布](../../plugins/build/jr.yaml)、[本地执行](../../plugins/just-run/local/jr.yaml)和[调度服务](../../plugins/just-run/service/jr.yaml)。挂载保留提供方的签名、动作与契约。
- [选择命令环境](../../docs/records/decisions/261217-select-command-environments-explicitly.md)。`jr` 与 `global-jr` 共享命令树和 `just-run.min.mjs`。前者选最近项目，只有找不到项目才用全局；后者显式选全局。选中项目后按 `defaultCli` 或公开命令分派，缺命令不回退。
- [CLI 插件](../../plugins/cli/README.md)把多级签名和子树解析为同一命令树，校验数量、类型、重复和互斥，再把具名字段交给动作处理业务约束。根树优先匹配子命令，未匹配时用 `argv: true` 交给 `$package.invoke`。分派器消费前置选版和命令名，其余参数原样转交。`project run` 可按依赖别名绕过重名；`preview`、`run` 用 `stopAtPositional` 保留目标后的输入。
- [分开查询](../../plugins/README.md)。`project list/info` 默认查全局已启用的发行项目；`plugin list/info` 查所选环境的公开入口，可用 `--project` 指定项目。两组命令用 `--source` 时只查指定源，不安装。入口详情按声明提供契约和示例；单项返回对象，多项返回数组。
- 指定目标的 `install` 只准备版本，`use` 启用，不带目标的 `install` 按声明和锁恢复。按 SHA-256 校验并共享制品，保留各版来源与依赖。全局命令分别 `link`、`unlink`，用户路径另由 `setup` 管理。

### Resulting Impacts

- `project inspect` 只展开文档内引用，保留挂载、依赖、模块和外置 Schema 地址。运行与打包再按选版解析挂载。分别验证根清单直接改绑和提供方改签名，避免把入口改名当作调用目标变更。
- 查询消费者用 `plugin list` 定位，再用 `plugin info` 取详情。命令树的 `--help` 保留对象示例，`--help=cli` 按实际调用路径渲染。按[离线交付决策](../../docs/records/decisions/261217-deliver-offline-usage-docs.md)从完整安装版复跑笔记示例；单文件内嵌 Skill。
- 独立 JR 保留管理、托管和再构建能力；[Generate](../../plugins/generate/README.md)单独构建和安装。隔离检查首装、缺件修复、锁版、调度接续与用户入口。

## Risks / Trade-offs

- 声明展开须保留预算、槽位和来源。结构化帮助和静态查询不加载目标模块；直接启动的脚本自行解释帮助，受信预览会加载模块。
- 临时 `JR_HOME` 不能隔离用户 PATH。路径写入与撤销只在显式指定的临时 `--profile` 上验证。

## Open Questions

无待定设计。运行验收与覆盖缺口见[任务清单](tasks.md#verification)。
