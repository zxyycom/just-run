# 管理服务

管理员负责启停、检查、调额、清理、[改序](#跨批调整派发顺序)、[激活待派发批次](#激活待派发批次)和[开放项目动作](#激活项目动作)。普通用户可以[控制批次](batches.md#根据回执继续)和[按摘要取件](files.md#按摘要取件)；[受限上报方](../service/instances.md#管理输入和受限上报)只能探活和上报获准的来源与对象。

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
| 顶层 `queueVersion` | 使用[待激活](batches.md#待激活)、[插队](#插队激活)或[改序](#跨批调整派发顺序)前，确认值为数字 `1`。查询失败、字段缺失或不符时停止。探活的 `version` 不能证明有此能力，也不要降级为普通提交 |
| `queue.revision`、`queue.entries` | 当前队列修订与按尝试次序排列的申请。不是执行历史或必然的完成顺序 |
| `faults` | 按依赖核对停发状态。排除故障后用 [`restore-fault`](recovery.md#管理员恢复) 恢复 |

查队、改序和激活都用原连接和管理员身份。CLI 用 `global-jr service manage --config .local/service.yaml <操作> --file <文件>`，[也能读标准输入](../service/instances.md#管理输入和受限上报)。HTTP 用 `POST /manage/<操作>`，正文是同一个 JSON 对象（`Content-Type: application/json`）；[源码客户端](../../src/client.ts)和进程内宿主分别用 `client.manage(操作, 对象)`、`host.manage(操作, 对象)`。查 `inspect` 传 `{}`，CLI 可省略。

## 跨批调整派发顺序

**改序只决定谁先尝试，不保证先完成。** 队首暂时受阻时，后面的申请可以先获配。必须等另一项结束时，同批用[前置关系](../execution/scheduling.md#同批前置关系)，指定旧项等新批结算用[插队激活](#插队激活)。

1. **查位置**。从同一次 `inspect` 取 `queue.revision` 和 `queue.entries`。按 `ref.batchId`、`ref.submissionId` 和 `ref.id` 核对原回执与项名。只选有 `ref` 的条目，目标和锚点都要复制**完整的 `ref`**，不带同级的 `status`、`reasons`。
2. **准备移动**。`move` 是非空数组，每步有 `target` 和 `before`、`after` 二者之一，表示把目标紧挨着放在锚点之前或之后。按数组顺序处理，目标不可重复，未移动项相对次序不变。最终排列中，仍在队的初次申请不能越过其前置项。
3. **只改序**。把 `revision` 和 `move` 保存为 `move.json`，执行 `global-jr service manage --config .local/service.yaml reorder --file move.json`，返回与 `inspect` 同形的管理视图。确认新顺序，冲突或断流时[重新核对](#处理拒绝或回包丢失)。若还要同时放行一批，改为一次 [`activate`](#激活待派发批次)，不要先发 `reorder`。见[计数示例](#试跑改序和等待)。

| 队列条目 | 怎么看 |
| --- | --- |
| `ref.kind: "start"` | 初次申请。等待激活或同批前置时已有位置，尚未绑定实际调用，可能还不在 [`inspect.items`](limits.md#查额度和等待) 中。若复用已有调用，多余位置撤掉；共享申请只按原位置移动一次，仍在等它的后继不能越过这个位置 |
| `ref.kind: "usage"` | 运行中排队调额。`ref` 还带原执行的 `run` 和本次的 `requestId`。移动不换票、不改占用或截止时间；下一次申请是新位置 |
| 没有 `ref` | 只供查看，例如嵌套调用、组合子批和外部租约。不能用它们手造移动目标或锚点 |

`status` 是申请状态（`pending` 或 `paused`），不是批次状态。`reasons` 说明此刻哪些条件未满足。例如 `condition` 中的 `awaiting-call` 表示还在等实际调用；`delivery` 表示[原执行还没接回动态申请](recovery.md#中断后核对)。即使队列显示 `pending`，原批次也可能仍待激活。按[批次回执](batches.md#根据回执继续)判断是否放行，不从队列反推业务前置或暂停来源。

## 激活待派发批次

1. 按原号查[待激活批次](batches.md#待激活) B，确认接管身份与提交回执一致、`activation.status` 仍为 `held`。只放行就把 `{"batchId":"B","submissionId":"替换为原回执中的值"}` 保存为 `intent.json`，不传 `revision`。
2. 需要同时[改序](#跨批调整派发顺序)或[让旧项等待](#插队激活)时，在同一份意向中加入 `revision`（本次 `inspect` 的 `queue.revision`），再加 `move`、`pause` 或两者。保留完整意向以备核对。
3. 执行 `global-jr service manage --config .local/service.yaml activate --file intent.json`。宿主确认原绑定仍可用且获准启动，校验整份意向并一起保存后才派发。返回的是 **B 的回执**。核对 `id`、`submissionId` 和 `activation.status: "active"`；放行不解除其他暂停，也不代表获配或完成。组合激活另有 `activation.queueRevision`，记录激活生效时的修订，不用于下一次改序。

### 插队激活

要让旧批 A 的指定项等 B **全部结算**，在激活意向中加 `pause`，例如 `{"batchId":"A","submissionId":"替换为A的接管身份","items":["second"]}`。只加 `pause` 和 `revision` 就能严格等待，无需移动任何申请。单加 `move` 和 `revision` 时，A 仍可并行或补位。

- `pause` 指向另一批普通提交或已激活的批次。`items` 是非空、不重复的顶层项名列表。可选等前置、未开始调用或初次申请仍在排队的项。运行中的根调用须有已接回、仍在等待的[动态申请](limits.md#查额度和等待)。正在异步求键但还没有根票、已获配而未等新额度、停止中、已结算或待核对的项都不能选。
- 宿主还会检查涉及的运行票，包括嵌套调用、关联组合子批和共享等待位置。**只要有一张票仍持有正额度就拒绝整份意向**，即使根票不占额度或 B 不需要同一种资源。例如子调用持有 CPU 等 GPU，暂停它可能让 B 等不到 CPU。
- 等待只限制所选位置的新派发和新增占用，不抢占在途工作，也不阻止归还。[共享调用](../plugins/binding.md#嵌套调用与复用)仍可为其他未暂停的等待者执行。B 全部结算后只解除这次等待，不恢复旧顺序。按[两批回执核对回接](batches.md#插队后核对回接)。

### 处理拒绝或回包丢失

| 情况 | 下一步 |
| --- | --- |
| 400 参数错误 | 核对字段和数组。不要传整表 `order`、重复移动同一目标或只给激活加 `revision` |
| 403 无管理权，或 404 找不到批次或项 | 核对身份、原服务和项名，勿改投其他服务 |
| 409 冲突 | 重新查回执和队列。修订过期、申请失效、越过前置、移动后次序未变、等待范围不合法都会被拒绝。激活还须核对提交方式、接管身份、停止记录和授权。校验未通过时整单不生效，不要自动替换修订重试 |
| 断流、超时或保存未确认 | 不推断操作失败。先按原号核对接管身份和最新队列；存储故障按[中断后核对](recovery.md#中断后核对)处理。单独改序要重新判断是否仍需移动 |

`activate` 按整份意向查重。`activation.intentDigest` 标识已生效的意向（忽略对象键顺序，保留数组顺序）。原样重放，包括原修订，只返回当前回执，不会覆盖后续改序；改变已生效的意向报 409。

### 试跑改序和等待

只在自己启动的空白[本机计数服务](batches.md#本机示例)试跑，准备好 `examples/batch.yaml`，确认 A、B 未用过并[核对管理能力](#检查目标服务)。先将 `{"name":"cpu"}` 保存为 `cpu.json`。本例临时暂停整个示例池，避免计数动作在查队前就结束；**真实插队不需要暂停池**。

```powershell
global-jr service manage --config .local/service.yaml pause-limit --file cpu.json
global-jr batch submit --config .local/service.yaml --id A examples/batch.yaml
global-jr batch submit --config .local/service.yaml --held --id B count hello
global-jr service manage --config .local/service.yaml inspect
```

保存两份提交回执。确认 `queue.entries` 依次是 A 的 `first`、`second` 和 B 的 `default`。把下例的 `3` 换成实际 `queue.revision`，按回执替换两批的 `submissionId`；`target` 和 `before` 的值分别复制 B 的 `default`、A 的 `first` 的完整 `ref` 对象，保存为 `intent.json`：

```json
{
  "batchId": "B", "submissionId": "B的接管身份", "revision": 3,
  "move": [{
    "target": {"kind":"start","batchId":"B","id":"default","submissionId":"B的接管身份","key":"B的原位置"},
    "before": {"kind":"start","batchId":"A","id":"first","submissionId":"A的接管身份","key":"A的原位置"}
  }],
  "pause": {"batchId": "A", "submissionId": "A的接管身份", "items": ["second"]}
}
```

```powershell
global-jr service manage --config .local/service.yaml activate --file intent.json
global-jr service manage --config .local/service.yaml inspect
global-jr batch status --config .local/service.yaml A
```

核对 B 的 `activation.pause.status` 为 `waiting`，队列中 B 在 A 前，A 只有 `second` 的 `pausedBy` 含 B。恢复示例池后，两批都应完成。若 `wait` 先返回了暂停，稍后按原号再查，直到 B 的 `activation.pause.status` 为 `released`，A 的 `second` 不再带 B，结果为 6。

```powershell
global-jr service manage --config .local/service.yaml resume-limit --file cpu.json
global-jr batch wait --config .local/service.yaml B
global-jr batch wait --config .local/service.yaml A
```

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
