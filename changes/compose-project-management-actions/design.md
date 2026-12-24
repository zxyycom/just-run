# Design

让项目管理函数直接服务于动作和 CLI，由 CLI 单独处理终端协议。

## Context

[项目清单](../../plugins/just-run/project/jr.yaml)已同时公开命令和动作，包括 `link`、`unlink`、`setup`。[动作实现](../../plugins/just-run/project/index.ts)复用了 [manageProject](../../src/install.ts)、[queryEntries](../../src/discovery.ts) 和 [setup](../../src/setup.ts)，但基线的[终端包装](../../plugins/just-run/terminal.ts)让父动作收到的是文本和退出码。

## Goals / Non-Goals

覆盖项目和全局环境的依赖管理、项目和入口的列表与详情、清单检查，以及命令链接和用户 PATH 设置。沿用[下载、启用、链接与路径设置的分工](../../docs/records/decisions/261216-version-command-and-action-exports-together.md)。安装目录升级和服务管理另行设计。

## Decisions

### Intended Change

动作成功返回业务值，失败抛出可定位的错误。CLI 把[命令环境](../../docs/records/decisions/261217-select-command-environments-explicitly.md)和参数转换为动作输入，负责展示和退出状态。只有原样转发命令的入口保留终端协议。

| 动作 | 目标与效果 |
| --- | --- |
| `add/install/use/update/remove` | 明确选择项目目录或全局环境。写入前核对[真实目录](../../src/environment.ts)，拒绝缺失、冲突或借项目路径指向全局的目标。 |
| `link/unlink` | 按全局公开命令名创建链接或撤销受管链接。拒绝项目目标，保留同名非受管文件。 |
| `setup` | 默认预览命令目录和持久配置目标。明确选择应用或撤销，两者互斥；撤销只处理匹配的受管设置。 |
| 列表、详情与清单检查 | 逐项核对取件、缓存写入等副作用。仅纯读取入口声明只读，允许 `ctx.get` 取值。 |

### Resulting Impacts

- 核对动作输入和结果契约，尤其是空列表、未找到入口、同名来源和更新失败。保留原有安装回滚，不在运行时按 `exitCode` 字段猜测失败。
- 用第二个项目分别执行直接 CLI、`run` 和父动作嵌套调用。对照[安装测试](../../tests/installation/install.test.ts)与[查询测试](../../tests/installation/discovery.test.ts)，补充公开动作路径。用一个正常返回 `{exitCode: 1}` 的普通函数验证不会误判。
- 按[链接联验](../../tests/installation/manage-tools.integration.ts)和[路径测试](../../tests/installation/setup.test.ts)隔离全局目录并显式指定临时 profile。仅设置 `JR_HOME` 仍会触及[默认启动文件或 Windows 用户 PATH](../../docs/installation/commands.md#选择路径配置)。真实用户环境不作为测试目标。
- 按新契约同步帮助、[安装说明](../../docs/installation/start.md)、[示例](../../examples/project-versions.md)和测试。随版实物验收归 `deliver-official-tool-actions`。

## Risks / Trade-offs

按用途保留快捷命令，不为旧参数、输出和动作结果另设兼容层。读取 `result.stdout` 的调用方需要调整。改变写入语义时，旧调用应明确失败，不能静默改写另一目标。

[公开动作](../../docs/records/decisions/261217-describe-projects-through-manifests.md)让调用方能发现和复用接口。目标参数表达写入意图，实际执行仍受调用环境和授权约束；托管入口单独决定开放范围。

## Open Questions

无。

## Implementation Observations

命令适配与结构化动作分别绑定。项目写入显式指定目录，或单独指定 `global: true`。源码链接使用 JR 源码入口，安装版从随版模块定位长期入口。查询安装记录核对已有文件；来源查询可读发行元数据，获取和写入制品由安装动作负责。
