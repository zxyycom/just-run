# 管理服务

管理员负责启停、检查、调额、清理、[激活待派发批次](#激活待派发批次)和[开放项目动作](#激活项目动作)。普通用户可以[控制批次](batches.md#根据回执继续)和[按摘要取件](files.md#按摘要取件)；[受限上报方](../service/instances.md#管理输入和受限上报)只能探活和上报获准的来源与对象。

## 检查目标服务

先核对[目标和凭据](batches.md#准备与连接)。例如，检查[本机计数服务](batches.md#本机示例)时，先确认 `instance` 符合预期且 `admin: true`，再查状态。`--connect-only` 只连接已启动的服务。

```powershell
global-jr service health --config .local/service.yaml --connect-only
global-jr service manage --config .local/service.yaml inspect --connect-only
```

| `inspect` 返回什么 | 下一步 |
| --- | --- |
| `plugins`、`attachments` | 核对动作的 `active`（新提交选用）和 `available`（已加载），按接入名、修订和动作列表[选择换版方式](#激活项目动作) |
| `subscriptions`、`triggers` | 查动态订阅名、规则进度和 `lastId`，据此[查看触发结果或暂停规则](events.md#控制规则和批次) |
| `limits`、`usage`、`pausedLimits`、`items` | [查额度和等待](limits.md#查额度和等待)，区分调度记录和批次回执。业务留在外部进程时用 [`lease`](limits.md#在外部进程执行只申请共享额度) |
| `orderRevision`、`order` | 核对当前优先列表及修订，用 [`reorder` 跨批调整派发顺序](#跨批调整派发顺序) |
| `faults` | 按依赖核对停发状态。排除故障后用 [`restore-fault`](recovery.md#管理员恢复) 恢复 |

管理命令沿用同一连接。对象参数可用 [`--file` 传文件或标准输入](../service/instances.md#管理输入和受限上报)，下文用 PowerShell 7.4+。

## 激活待派发批次

只有管理员能激活[待激活批次](batches.md#待激活)。先核对目标实例、原提交回执和放行范围。激活只接受 `batchId` 和 `submissionId`，不接受 `revision`、`order` 或 `pause`。需要同时改序或暂停其他项时停止，不要拆成多次操作。

1. 查原号，确认当前回执与保存的接管身份相符、`activation.status` 仍为 `held`。把 `{"batchId":"B","submissionId":"替换为原回执中的值"}` 保存为 `intent.json`，两项分别取自原回执的 `id` 和 `submissionId`。
2. 沿用原连接执行 `global-jr service manage --config .local/service.yaml activate --file intent.json`。同一对象可传给管理员的 `client.manage("activate", intent)`、进程内的 `host.manage("activate", intent)` 或 `POST /manage/activate`。普通用户请求激活返回 403。
3. 宿主核实原绑定仍可用且允许启动，保存激活意向后才派发。返回的是**该批次的回执**。核对 `id`、`submissionId` 和 `activation.status`（应为 `active`）；这只表示已放行，仍须按[各项状态](batches.md#根据回执继续)判断获配与完成。

**激活回包丢失**：先查原号和接管身份。`activation.intentDigest` 标识已生效的意向；原样重放只返回当前回执。接管身份不符、并非待激活提交或激活前已停止过任一项时返回 409，不要改用新身份重试。

## 跨批调整派发顺序

管理员用 `reorder` **替换整个服务的优先列表**。它决定就绪项竞争额度的先后，不能保证整批依次完成。需要等 B 结算才继续派发 A 时，先[暂停 A](batches.md#暂停停止和重跑)，核对未结项，待 B 结算后再恢复 A。已获配的工作继续执行。

1. 沿用原连接执行 `global-jr service manage --config .local/service.yaml inspect`，查 `orderRevision` 和 `order`。同时查各批回执，保留仍需优先的其他批次项。
2. 按 `batchId` 和顶层项 `id` 列出希望优先的项。可选尚在等[前置](batches.md#前置项尚未结束或已失败)或初次派发的项，以及调度票为 `running` 但[动态申请](limits.md#查额度和等待)仍是 `pending` 或 `paused` 的项。共享调用只选原持票位置，组合内部子批和外部额度申请不在此列。
3. 将下例保存为 `order.yaml`，用查到的修订号和实际项替换示例值。假设修订为 3，只有 B 的两项和 A 的一项需要优先：

```yaml
revision: 3
order:
  - {batchId: B, id: one}
  - {batchId: B, id: two}
  - {batchId: A, id: two}
```

运行 `global-jr service manage --config .local/service.yaml reorder --file order.yaml`。程序接口用 `host.manage("reorder", { revision, order })`，HTTP 用 `POST /manage/reorder` 传同一对象。核对返回的 `orderRevision` 已加一且 `order` 与提交一致。

- **顺序**：先选列表中能获配的项。若 `B/one` 暂停而 `B/two` 已就绪，后者可先获配。其余项按原优先级和排队规则竞争。改序保留暂停、原绑定、动态申请号、持有量和截止时间。用最新修订和 `order: []` 恢复默认顺序。
- **修订**：从 0 开始，重开保留。普通结算不改修订，列表可能仍含已执行项，下次提交须剔除。清理列表引用的批次会移除对应条目并增加修订。
- **失败**：格式错误或重复项返回 400，批次或项不存在返回 404，修订过期、目标已获配且没有等待申请、停止中或待核对返回 409。校验失败整份不生效。冲突或回包丢失时重新查 `inspect` 和原批次回执。

## 激活项目动作

安装、更新依赖或修改锁文件不会自动切换已配置的服务动作。换版前先确认原动作由谁开放。一个服务可以同时使用以下两种来源：

| 绑定来源 | 如何开放和换版 | 如何停用 |
| --- | --- | --- |
| 项目声明服务入口，`attachments` 中有对应接入 | 用 [`preview-attach` 和 `attach`](../service/attachments.md#选择实现与换版) 核准修订；受信源码自动重载须显式授权 `dev: true` | [`detach`](../service/attachments.md#退出接入) 移除接入 |
| 部署方逐个配置动作 | 新建状态用 `init.plugins`，已有状态从服务启动时读取的顶层 `catalog` 选候选，用 [`register`](#切换新提交的绑定) 切换 | `unload` 停用新提交的绑定，保留旧调用所需的版本 |

切换只影响新工作。原批次和已登记待办各自保留当时的绑定及可见范围，包括调用时才在回调实参中出现的动作。共享调用接续时沿用发起方的绑定与额度策略，不借用其他等待者的权限。备份两种来源时要[分别保存原件](recovery.md#保存和恢复)。

### 在服务配置中选动作

**项目声明依赖，服务选择开放哪些动作**。例如[排序示例](../../examples/README.md#两个项目共用一次提交)的[使用方](../../examples/service/jr.yaml)给排序项目取名 `rank`。[服务配置](../../examples/service/service.yaml)把它的公开动作绑定为 `$choose`：

```yaml
init:
  plugins:
    choose: {project: ./jr.yaml, alias: rank, action: choose}
```

`project` 相对服务配置指向**使用方清单**，`alias` 是其中的依赖别名，`action` 是提供方的公开动作名。组合请求里的依赖由声明组合的项目解析，不自动对客户端开放。客户端从请求中选择的槽位动作和回调须另行启用，如示例中的 `candidates`、`stable` 和 `fast`。

| 动作来源 | 如何选定实现 |
| --- | --- |
| [源码目录](../projects/create.md#本地项目) | 使用方引用提供方清单。联调可以同版重载，无需发布 |
| [已安装的直接包](../projects/create.md#包依赖与默认动作) | 使用方声明 `{package: 包名}`，按 pnpm 实际安装结果加载。服务绑定不填 `version` |
| [JR 发行项目](../installation/releases.md#安装与选版) | 首次初始化默认按使用方 `jr.lock` 选版。运行中用 `catalog` 注册时写明已安装的精确 `version` |
| [直接模块](batches.md#本机示例) | 不经过项目别名。用 `catalog` 注册时须给模块指定 `version`，修改入口或绑定描述要换版本 |

托管源码或直接包时，使用项目内的 JS/TS 模块或 YAML 组合。导入路径用字面量，运行时读取的交付文件列入 [`resources` 路径数组](../distribution/resources.md#随项目交付资源)，例如[采集程序](../../examples/service/rank/jr.yaml)。映射或生成的资源先在作者端打包。激活时固定所选实现、组合请求、依赖和声明资源，不冻结外部实时业务数据。动作的 `uses` 还须对应服务共享额度。

使用可选项目 Generate 时，先按其[托管说明](../../plugins/generate/README.md#托管生成)配置渠道和存储。将 `generate` 绑定为 `shot` 后，离线渠道的示例为 `run: {$shot: {profile: demo, model: echo, prompt: hello}}`，成功后用该项 `result.files` 中的摘要[取件](files.md#按摘要取件)。

## 切换新提交的绑定

`register` 的 `name` 是服务动作名，`alias` 是 `catalog` 中的候选名。若需新增候选，先按[保存和恢复](recovery.md#保存和恢复)安排停机，再修改配置并重启。修改 `init.plugins` 不会覆盖已有状态。

例如，使用方把已安装的 JR 发行项目取名为 `media`，服务把它的 `generate` 动作开放为 `shot`。要切换到已安装的 `2.0.0`，在服务配置中准备以下候选（按实际版本和使用方路径替换）：

```yaml
catalog:
  next: {project: ./jr.yaml, alias: media, action: generate, version: '2.0.0'}
```

确认 `service.yaml` 指向目标服务，已经备好匹配的渠道、存储和旧单所需的制品，再执行：

```powershell
@{name='shot'; alias='next'} | ConvertTo-Json | global-jr service manage --config service.yaml register --file -
global-jr service manage --config service.yaml inspect
```

在 `plugins` 中核对 `shot` 的版本、`active` 和 `available`。候选加载失败时保留原绑定。只需停用该配置动作时，给 `unload` 传 `{"name":"shot"}`，无需指定候选。动态接入的动作由原接入管理，服务拒绝用 `register` 或 `unload` 改动。

### 试跑同版重载

按[排序示例](../../examples/README.md#两个项目共用一次提交)从完整发行版复制两个目录到受信的单用户环境。进入新副本的 `examples/service/`，选空闲回环端口。启动前保留 `service.yaml` 的全部 `init.plugins`，另加顶层候选：

```yaml
catalog:
  next: {project: ./jr.yaml, alias: rank, action: choose}
```

运行 `global-jr serve service.yaml`，确认 `started: true`。另一终端在同目录执行 `global-jr run request.yaml`，核对 `sample-1` 的结果为 `A`。保留原件，在副本的 `rank/actions.mjs` 中将 `choose` 的返回语句改为 `return "test";`。管理员在第二个终端执行：

```powershell
@{name='choose'; alias='next'} | ConvertTo-Json | global-jr service manage --config service.yaml register --file -
global-jr service manage --config service.yaml inspect
```

这里的 `alias: next` 指 `catalog.next`，不是项目别名。候选加载失败时保留原绑定；成功后查 `plugins` 中 `choose` 的 `active` 和 `available`。同一模块的其他动作不变。

将 `request.yaml` 另存为 `next.yaml`，只把 `id` 改成 `sample-2`。运行 `global-jr run next.yaml`，首项 `result.items[0].result` 应为 `test`。用 `global-jr batch status --config service.yaml sample-1` 查原号，`items[0].result` 仍为 `A`。最后用 `global-jr service shutdown --config service.yaml` 关闭自己启动的示例服务。

## 清理记录和关停服务

- `global-jr batch cleanup --config service.yaml trial` 只清理整批已结算记录，仍有调用或其他批次引用时拒绝。确认返回 `removed: true`，外置文件另管。清理后不能再依靠这条记录查重。
- `global-jr service shutdown --config service.yaml` 停止触发，等待收尾和保存状态后关闭服务。只关闭有权关停且已确认无人使用的实例；关停不接受 `--start`，也不代表已取消上游任务。[具名实例的按需启动授权](../service/instances.md#选择与启停)单独管理。
