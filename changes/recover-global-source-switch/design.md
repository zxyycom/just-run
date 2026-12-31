# Design

由 Install 对一个全局发行别名计算实际差异。失败时只撤销可核实的本次写入；成功后切回则按现状重新确认。

## Context

[受管默认版切换](../../docs/records/decisions/261230-switch-only-default-jr.md)只更新部署的 `default.json`。即使命令名、版本都相同，换源也可能换掉执行的代码。按[换源决策](../../docs/records/decisions/261231-confirm-global-release-source-switches.md)，B 不继承 A 的部署授权。

## Goals / Non-Goals

让用户在改绑定前判断哪些直链会变，保留未选项和恢复依据。同源仍用 `use` 或 `update`；固定入口、跟随默认版的链接和项目依赖各自管理。

## Decisions

### Intended Change

1. **核对声明再准备。** `global-jr deps engine` 的 `source` 只说明锁定来源；用 `inspect` [核对显式声明](../../plugins/install/docs/releases.md#核对别名和来源)。
   [准备候选](../../plugins/install/source-switch.ts)可取件并写缓存，保留旧入口。首参填全局别名，`--prepare` 填清单地址或发行名。按名须指定 `--source`，切换时固定精确版。
2. **只读预览。** `--candidate` 接受本 Home 的候选清单路径。核实两套缓存、比较来源、版本、约束、命令和动作的入口及摘要。
   按[实际归属](../../docs/records/decisions/261230-verify-global-install-targets.md)列出直链改指、撤销或不部署。缺件不补取；归属不明时阻止切换，不给确认值。
3. **确认整份变更。** 核对每条直链后，原样重传预览参数并加 `--confirm <token>`。[安装方](../../plugins/install/install.ts)在同 Home 的[写锁](../../docs/records/decisions/261230-serialize-global-install-writes.md)内重做预览。
   确认值覆盖 Home、别名、新旧身份、差异、项目范围、文件及空缺位置。相关文件即使被同字节替换也须重新预览。
4. **备份后再撤链。** 先存原声明、锁、制品位置和直链原件，再撤旧链、[保存声明和锁](../../plugins/install/state.ts)、建新链。复核发布结果后写完成标记。
   出错时按相反顺序恢复，只撤销能证明属于本次的写入。遇到替换件保留现场，报告未恢复路径和备份。
5. **重新确认切回。** `--rollback` 用成功返回的编号核实完整记录、当前 B 和原 A 的缓存及来源，重新预览并用新的 `token` 确认。
   恢复原来源、版本和约束，补回因 B 不再导出而撤下的直链。后来主动 `unlink` 的命令保持撤销，不整份覆盖 Home。

### Resulting Impacts

- **命令说明**：[Manager 清单](../../plugins/manager/jr.yaml)用 `description` 说明全局目标、前提与项目用途。
  CLI 结合当前入口、签名、选项和示例[生成帮助](../../docs/records/decisions/261227-generate-help-from-description.md)，完整步骤归 [Install](../../plugins/install/docs/releases.md#更换发行源)。
- **查询范围**：源码和普通包可[搜索](../../plugins/manager/docs/search.md#限定范围)直接依赖 `package`（Manager）的根命令 `switch-source`。
  完整独立版的[管理清单](../../plugins/README.md#组合随版工具动作)只导出动作，换源查 `switchSource`。JR 内嵌子命令用 [`show --artifact`](../../plugins/manager/docs/query.md#查询交付的命令和来源) 点查。
- **程序入口**：[Manager](../../plugins/manager/index.ts) 的 `$manage.switchSource` 和同名函数每步须传 `global: true`，不接受 `in`。
  [Node](../../plugins/install/README.md#从-node-更换全局发行源) 调用 `manageDependencies("switch-source", args)`，不传使用方清单。
- **CLI 范围**：项目根目录是位置参数。误传 `--in` 会收到通用未知选项提示；[`--` 后按字面读取](../../plugins/cli/README.md#签名与选项)。`-- --in ./app` 列的是两个项目，即使返回确认值，目标仍是全局。
- **兼容性**：只读指定项目的声明与锁，不加载实现。提供方与锁是否匹配、同发行名的版本范围、宿主 `runtime` 分开判断。只有导出 `jr` 的 `just-run` 才可比宿主版本。
  坏锁不抹掉根声明已知的冲突。未知项和未评估的动态调用不作兼容保证。
- **检查成本**：构造命令表时只为导出 CLI 的绑定解析目录，避免为纯动作依赖反复展开源配置。完整绑定仍参与动作冲突和使用方校验。
- **服务**：[具名实例下次启动](../../plugins/service/docs/operations/instances.md#第一次启动)需要该 Home 唯一导出 `global-jr` 的 `just-run` 发行绑定。先另行核对状态兼容性和备份；正在运行的服务和业务数据不随换源或切回改变。

## Risks / Trade-offs

直链可能[短暂缺失](../../plugins/install/docs/commands.md#换版时找不到命令)，PATH 可能命中别的文件。换 JR 本身时用独立受信入口，结束后在没有同名函数的新终端核对实际路径和输出。

写锁不约束旧写入者或手工编辑，也不提供跨文件原子性。强杀后先停写核对[换源记录](../../plugins/install/docs/dependencies.md#核对换源记录)。缺少匹配的 `.json.done` 只供人工核对。记录含私有配置，不自动清理；需要切回期间保留记录、旧制品和源配置。

[0.3.0 发行说明](../../docs/releases/0.3.0.md#按原安装方式切换)中的移除再启用是旧流程。以实际入口的 `switch-source --help` 核实支持，不能只看版本号。仅[旧版成对链接](../../plugins/install/docs/commands.md#从旧版成对链接升级)需用相应旧入口成对撤销，再按需分别建链。

## Open Questions

无。
