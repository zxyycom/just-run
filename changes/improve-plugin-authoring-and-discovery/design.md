# Design

从消费项目查动作、换通道和核对版本的过程出发，区分已有能力与仍需验证的改进建议。

## Context

### 找候选与按请求引用查契约

在 [System One 离线示例](../../plugins/extensions/system-one/examples/offline/jr.yaml)目录，使用方没有公开入口，`global-jr show --in .` 返回 `[]`。这不影响使用直接依赖。

[`search`](../../plugins/manager/docs/search.md#限定范围) 默认查本层和本地可解析的直接依赖，覆盖插件、公开动作和根命令，不读动作 Schema。

`global-jr search check --in . --kind action` 只查动作，命中别名 `system-one` 下的 `check` 和 `check-media`。
在 Node 中选中一条候选 `row` 后，可用 [`show(row.show)` 点查契约](../../plugins/manager/docs/search.md#逐项查契约示例和同版说明)。

手里已有 `$system-one.check` 时，搜索关键词 `system-one.check` 在本例中没有命中。按[直接依赖别名和原动作名](../../plugins/manager/docs/query.md#查找并调用原动作)精确查询：

```sh
global-jr deps system-one --in .
global-jr show check --from system-one --kind action --in .
```

用 `deps` 核对来源和版本。`show` 返回 `name: system-one.check`、`declaration.name: check` 和契约。不带 `--from` 时只查本层公开名，不自动拆分带点的名字。

### 换通道和复用输入约束

**JR 回调**：[预览](../../plugins/actions/docs/binding.md#回调参数)检查表达式、绑定和空对象占位。[声明为可选的包缺席时](../../plugins/actions/docs/binding.md#可选回调缺包时)，`unverifiedCallbacks` 标出未验证的回调目标。
单独预览目标不检查调用方的回调约定。[`ctx.call`](../../plugins/execution/docs/context.md#调用其他动作) 先按回调、再按目标检查实参。

**换通道**：System One 的 [Node 入口](../../plugins/extensions/system-one/README.md#在-node-中离线检查)可直接检查数据。[JR 请求](../../plugins/extensions/system-one/README.md#在-jr-项目中复用)中的 `$system-one.check` 可取上游文字，但只检查 `via` 和 `onAttempt` 的绑定，不调用这两个回调。
发送时须给 `$system-one` 指定 `via`。账户别名能否使用由通道判断。

**Settings 回调**：[单次命令](../../plugins/extensions/system-one/docs/settings.md#选择默认通道)从 Settings 取得[已授权的绑定](../../plugins/settings/docs/providers.md#绑定稍后调用的动作)。调用时也检查双方契约，但目标槽位中的嵌套调用会被拒绝。

**命令与动作**：构建时可[从类型生成动作契约](../../plugins/actions/docs/contracts.md#从声明生成帮助和校验规则)，[CLI 签名和选项](../../plugins/cli/README.md#签名与选项)仍需单独声明。
例如 System One 的 [`models` 命令](../../plugins/extensions/system-one/jr.yaml)已在[参数校验](../../plugins/extensions/system-one/commands.ts)中复用[动作 Schema](../../plugins/extensions/system-one/resources/schemas/models.schema.json)，另加了动作不接收的 `--refresh`。
交付后可用 [`show --artifact`](../../plugins/manager/docs/query.md#查询交付的命令和来源) 核对带结构化描述的命令、子命令和资源。

## Goals / Non-Goals

用第二个消费项目验证契约能否复用、通道能否替换。按[使用入口组合能力](../../docs/architecture/dependencies.md)：普通函数可直接用，命令只在需要动作契约时接到动作。供应商、账户格式和计费规则留给业务方。不涉及调度器重构或实例部署。

## Decisions

### Intended Change

以下优先级和验收场景均为建议，尚未决定是否新增接口。

1. **P1 · 离线核对回调实参。** 评估能否在实参已生成但不发起调用时，按原绑定检查双方输入契约，区分哪一方拒绝、哪些值仍待求取。
2. **P1 · 复用 CLI 字段。** 评估由作者选择从动作 Schema 复用简单字段、枚举、说明和默认值展示。位置参数、别名和命令专属选项仍由命令声明决定。
3. **P1 · 按请求引用找动作。** 只评估能否从 `$system-one.check` 直接查到契约，免去手工拆分别名和原名。
   [`show` 是否需要筛选入口摘要](../filter-plugin-list/proposal.md)另行核实。
4. **P2 · 作者目录升级与回退。** [专项测试](../../tests/installation/install-author.integration.ts)覆盖从同一[作者目录](../../plugins/install/docs/releases.md#从作者目录安装)用 `install .` 发布新版而不切换、用 `use .` 启用并更新锁和已有受管链接。
   补查回退和失败恢复，区别于[受管安装目录升级](../../plugins/delivery/docs/directory.md#在原位置升级)。
5. **P2 · 解释预览。** 评估能否按任务说明提供方、版本、动作、[本地或托管绑定](../../docs/composition/invocation.md#将原命令绑定到实例)、资源约束与待定项。文件访问、联网和费用提示须有声明来源，否则标为未知。
6. **P3 · 核对 JR 自身版本。** 从 [`global-jr check`](../../plugins/launcher/README.md#检查运行环境) 取得 `entry`。
   带结构化描述的发行入口可用 [`global-jr show global-jr --artifact <entry>`](../../plugins/manager/docs/query.md#查询交付的命令和来源) 读取 `provider` 和 `version`。
   待评估如何简化查询、覆盖无描述入口和核实构建来源。

### Resulting Impacts

| 验收场景 | 可观察结果 |
| --- | --- |
| 校验双方输入 | 调用方允许同一账户别名时，严格通道拒绝、宽松通道通过。再让调用方拒绝、目标允许，应指出调用方不接受。可选目标缺席时仍标为未验证。 |
| 离线检查 | 不执行目标、不求键、不取动态槽位、不申请执行额度、不占用调用位置。模拟发送次数为零；随后显式调用只发送一次。 |
| 修改一个枚举 | 源码命令、独立制品帮助、结构化查询和参数校验一致。仅展示 Schema 默认值时，省略字段仍保持省略。 |
| 从请求定位动作 | 与显式 `--from` 查询命中相同提供方、版本和契约。重名时有消歧提示，未导出的动作不因简写变得可见。 |
| 隔离升级 | 在临时 `JR_HOME` 演练 A → B → A；模拟构建失败和链接冲突后旧命令仍可用，来源变化须明确确认。 |
| 解释预览 | 保持普通预览的 JSON 稳定。区分声明与实际可用性，不连接实例，不新增材料、账户或凭据回显。 |
| 版本与选版 | 核对全局和项目内入口；保留 [`--version 别名@版本 <命令>`](../../plugins/install/docs/releases.md#临时试用) 的选版行为和项目命令参数转发。 |

## Risks / Trade-offs

静态通过只说明已知约束匹配，不能替代实际调用时的授权和双方校验。复杂 Schema 无法无损映射为命令行选项时，应保留手写声明。按引用查询不能跨环境重试，也不能沿未转导的依赖继续查找。

## Open Questions

- 离线检查只覆盖 JR 请求的回调，还是也覆盖 Settings 的授权绑定？JR 回调实参中尚未求值的槽位如何标明待定范围？
- 同名入口、含点名称及嵌套别名如何消歧？先用两个不同消费项目核对现有解析规则。
- 从作者目录回退或遇到构建失败、链接冲突时，锁和旧入口能否恢复？先记录隔离复测结果，再决定是否需要独立的升级变更。
