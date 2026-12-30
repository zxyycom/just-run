# Design

Install 先核对写入目标，再按变更前的证据判断哪些链接可以撤销。

## Context

[Manager](../../plugins/manager/target.ts)会比较项目与全局目录的真实路径。[Install](../../plugins/install/install.ts)按是否传入 `consumerManifest` 决定是否协调链接，却按清单所在目录选取 `jr.lock` 和[包操作目录](../../plugins/install/package.ts)。
因此换个清单文件名仍可能共用全局锁。`previousCommands` 识别源码和包链接时要求别名仍在声明中；[对照二](../../docs/records/investigations/261230-reproduce-global-command-links.md#对照二显式指定全局清单后链接残留)展示了该条件失效的后果。

## Goals / Non-Goals

落实[全局写入与撤销边界](../../docs/records/decisions/261230-verify-global-install-targets.md)，单次操作可独立验收。不新增归属库，不改变命令分派、PATH 或服务。

`bind-global-command-entry` 负责新链接使用的全局入口，本计划按文件记录的原入口核对。
`select-project-jr`（#21）负责受管选版；`switch-global-jr-safely`（#22）迁移时沿用这里的目标与归属判断。
本修复不等选版或迁移上线。

## Decisions

### Intended Change

**目标。** 在 `manageDependencies` 统一处理字符串路径和选项对象。
显式清单只表示项目；省略才表示全局。`link`、`unlink` 仍只接受全局。
Manager 保留 `--in`、`in` 和 `global: true` 的输入校验，Install 不反向依赖 Manager。

对 `install`、`add`、`use`、`update`、`remove`，比较使用方与全局目录的规范路径和真实路径，覆盖目录链接、Windows 联接和同根异名清单。路径尚不存在时从已有祖先解析剩余部分，允许独立项目初次接入。
显式项目与全局重合或身份无法核实时，在建目录、构建、下载、pnpm 和落盘前拒绝，不能改按全局执行。

**撤销。** 沿用 `previousCommands` 与 `managedLink`，把候选发现和归属核对分开。
只认当前 `JR_HOME/bin` 普通目录下指定命令的普通文件，按平台核对完整字节。
无需执行脚本或加载已失效的工具。

| 现场 | 处理 |
| --- | --- |
| 源码或包 | 从标记取原入口、别名和来源，与变更前绑定核对，按命令名重建并比对完整正文。兼容原有 `project run`、缺 `JR_CLI` 等模板；字段缺失须有其他证据补足。入口、源码或导出消失不抹掉原归属。 |
| 发行直链 | 用原锁、来源和导出确定制品路径，迁址时复核[缓存修订](../../plugins/sources/cache.ts)。只有完整正文匹配才认领。 |
| 绑定丢失、来源冲突或文件变化 | 脚本自述不能单独证明原归属。无法核实时保留文件，点名撤销明确失败。提示确认 `JR_HOME`、备份文件、从可信记录核对原别名和来源；获准恢复原绑定后重新比对，吻合才重试 `global-jr unlink <命令名>`，否则停止。 |

### Resulting Impacts

- 全局操作按变更前后差异限定范围。同名新工具不继承旧链接，未部署的命令不自动创建。恢复绑定也不授权覆盖同名文件。
- 沿用 `changeLinks`、[声明与锁保存](../../plugins/install/state.ts)和 pnpm 的回滚顺序。写入前复核目标、文件身份和内容；证据变化时停止。失败只撤回本次改动，保留旧格式原文；无法恢复时列出差异和下一步。
- CLI 拒绝时非零退出，动作和 Node 抛错。说明哪个目标冲突、如何显式选择全局，区分仅撤销链接和移除整个绑定。

## Risks / Trade-offs

缺少原绑定时可能多一次人工恢复，代价小于误删外来命令。路径检查只涉及目标及祖先；点名恢复只查相关证据，批量协调复用现有遍历，不为每个别名重扫命令目录或遍历其他项目。

## Open Questions

无阻塞项。旧格式无法补足归属时按证据不足处理。
