# Design

宿主给出短命令可用的全局入口，Manager 将它交给 Install，当前进程仍按原入口运行。

## Context

[普通包的两个 bin](../../scripts/prepare-node-project.ts)各自设置 `JR_INVOKED_AS`，再调用 `startSource`。
[Launcher](../../plugins/launcher/start.ts)把 `process.argv[1]` 记为 `launcherEntry`，供[自检](../../plugins/launcher/check.ts)定位实际文件。
[Manager](../../plugins/manager/index.ts)也把这个路径交给 [Install](../../plugins/install/install.ts) 写入短命令。
所以即使链接设置了 `JR_INVOKED_AS=global-jr`，重新启动 `bin/jr.js` 仍会改回 `jr`，按[最近项目](../../docs/records/decisions/261217-select-command-environments-explicitly.md)查找 `exec`。

## Goals / Non-Goals

只修正源码和包工具新链接的分派。保留直接运行 `jr` 选最近项目、缺命令不回退的行为。
`select-project-jr`（#21）负责受管选版，本项不依赖它。`switch-global-jr-safely`（#22）按[明确选择](../../docs/records/decisions/261230-switch-global-jr-by-affected-state.md)迁移旧链接或接入跟随默认版的入口。
`preserve-global-link-ownership` 负责[写入目标与失效链接撤销](../../docs/records/decisions/261230-verify-global-install-targets.md)。

## Decisions

### Intended Change

沿用[宿主提供全局入口的约定](../../docs/records/decisions/261230-bind-links-to-global-dispatch.md)。拟在已有调用上下文另传可选的全局分派入口，值为 Node 可直接启动的绝对路径。实际 `launcherEntry` 仍供自检、资源定位使用。

| 入口来源 | 谁决定新链接启动什么 |
| --- | --- |
| 普通 Node 包 | 制包方从同一份 bin 声明生成两个入口，均按安装后的位置显式传同包 `global-jr` 的 JS 文件。经 `startSource`、`start` 到 `runEnvironment`，不改变各自的调用名。 |
| JR 源码、共用单文件 | 源码主入口和单文件装配方确认自身支持按调用名选择全局环境时，给出自身。通用启动器不替未知宿主作此保证。 |
| 管理命令和动作 | [随版动作](../../scripts/tool-actions.ts)优先用提供方指定的 `import.meta.jrLauncher`，不能改绑到发请求的宿主。未随版固定时，只取本次宿主明确给出的全局入口。 |
| 直接调用 Install | 保留 [`manageDependencies` 的 `launcherEntry`](../../plugins/install/README.md)，由调用者显式指定能全局分派的固定文件。按原路径使用，不改写为推测的另一个文件。 |

Manager 将所选值传给 Install 的现有参数。只在新建源码或包链接时校验入口是否提供、路径是否安全、文件是否可用；失败指出命令和补救方式。
不从文件名猜兄弟路径，不把环境变量、当前执行文件或 PATH 中的同名程序当作能力证明。

### Resulting Impacts

- 沿用链接自身定位的 `JR_HOME`、`JR_CLI` 和 `exec --from <别名> -- <命令名>`，原样转交后续参数。保留[自定义全局命令限制和发行直链](../../plugins/install/docs/commands.md#管理独立命令)。
- 入口记录与脚本实际调用一致，保留别名、来源和完整正文匹配。创建校验与旧正文重建分开，认领、撤销不要求旧宿主仍可运行。发布新宿主或更新同一来源不自动改写旧入口。
- 启动只多传一个路径；建链只核对所选文件。短命令仍直接启动一次宿主，不额外探测进程、扫描安装或按项目数增加查找。

## Risks / Trade-offs

任意 Node 文件能否全局分派由提供方保证，文件存在只证明路径可用。缺少声明时拒绝新建，比悄悄运行项目代码更可诊断。
只测源码共用入口、只看链接正文或进程退出码，都会漏掉普通包误分派。真实双 bin 要从项目内核对实际提供方。

## Open Questions

无。
