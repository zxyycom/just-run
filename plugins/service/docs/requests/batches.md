# 托管一批请求

用 `global-jr batch` 把整批请求交给服务。服务保存后返回回执，客户端退出不取消工作。**提交中断先连回原服务[查原号](#根据回执继续)，勿换号重投。**

- **已有服务**：[确认连接](#准备与连接)，选择[普通提交](#提交新批次)或[等管理员放行](#待激活)。
- **另一个进程提交了什么**：[续读批次事件](#续读批次事件)。
- **想在本机试跑**：在受信单用户环境[启动计数服务、提交两项并核对结果](../../examples/count.md)。
- **从项目调用**：用[客户端动作](actions.md)取得回执，或[将原命令绑定到实例](../../../../docs/composition/invocation.md#将原命令绑定到实例)。

## 准备与连接

向部署方确认目标、[访问身份](../operations/instances.md#区分访问身份)和可用动作。**普通用户也能查询和控制该服务的其他批次并按摘要取件**，每个服务只承载同一数据授权范围。

用[全局命令](../../../../docs/composition/tools.md#运行-jr)检查已有服务。按实际目标和凭据变量名替换，**只选一行**：

```powershell
global-jr service health --instance default --connect-only
global-jr service health --config .local/service.yaml --connect-only
global-jr service health --connect 127.0.0.1:7310 --token-env JR_USER
```

- `--instance` 填[本机配置名](../operations/instances.md#选择与启停)。省略目标且请求文件未指定连接时用 `default`。实例可按配置启动，`--connect-only` 只查已运行的进程。
- `--config` 填受信配置路径，从中读取 `listen`。设有 `auth.local: true` 时核对本机身份。默认只连接；获准启动时可加 `--start`，仅在确认连接被拒后启动。
- `--connect` 只连指定地址。跨机须用 HTTPS；所有 HTTPS 连接都须用 `--token-env` 指定令牌变量名。只向已核实的目标发送凭据。

核对 `instance` 是部署方确认的进程身份，重启后重新核对。`admin: false` 不区分普通用户和受限上报方。

后续命令沿用同一目标和凭据。以下示例用 `--config .local/service.yaml`，请替换成已核对的连接选项。[客户端动作](actions.md#客户端动作的输入和回执)另有默认地址。

## 提交新批次

普通提交可立即派发。需要核准后才执行时用[待激活提交](#待激活)。若需核对接管身份 `submissionId`，上传附件或提交前请管理员[确认服务能力](../operations/management.md#检查目标服务)。

提交前选定并保存唯一的 `id`，省略 `--id` 时由命令生成。用 1 至 128 位英文字母、数字、`-`、`_` 或非首位的点。`trigger-` 加 64 位小写十六进制数留给自动触发。

假设已核对的服务开放了接收字符串的计数动作 `count`，提交号 `hello-1` 未用过：

```powershell
global-jr batch submit --config .local/service.yaml --id hello-1 count hello
global-jr batch wait --config .local/service.yaml hello-1
```

保存 `submit` 返回的回执，核对 `id` 为 `hello-1`。`wait` 等待原单；本例完成后 `items[0].status` 为 `done`、`items[0].result` 为数字 `5`。

中断时用 `global-jr batch status --config .local/service.yaml hello-1` [查原号](#根据回执继续)。

记录保留期间，按原号、原内容和原方式重放，返回当前回执。**已激活的批次仍按待激活方式重放**，不会重新挂起。换内容或换方式报 409。内容按服务实际收到的请求判断，忽略对象键顺序，保留数组顺序。

### 指定输入和连接

`batch submit` 接受[请求文件、标准输入或动作名加字符串](../../../inputs/docs/request-files.md#路径与标准输入)。用 `--inputs` 补传本机文件前须[核准读取范围](files.md#授权本机附件)。

与 `global-jr run` 不同，`batch submit` 在动作名后仍解析选项。传字面量 `--help` 时用 `--` 分隔。以下用新提交号 `trial-help`，完成后查到的计数应为 `6`：

```powershell
global-jr batch submit --config .local/service.yaml --id trial-help count '--' --help
```

请求顶层的 `scheduler` 只供 `batch submit` 选连接，调度条件另写在 [`schedule`](../../../dsl/docs/requests.md#调度)。指定 `scheduler` 时二选一：

- `scheduler.config` 相对请求文件解析，须显式传入指向同一文件的 `--config`。
- `scheduler.connect` 指定地址，与 `--config`、`--instance` 互斥。显式 `--connect` 须与它同源；携带 `--inputs` 或 `--token-env` 时必须显式指定 `--connect`。

### 待激活

上传附件或提交前，请管理员[确认目标服务支持待激活](../operations/management.md#检查目标服务)。无法确认时停止。**普通提交后再暂停可能已经太迟**。

`--held` 是提交选项，请求正文和[附件授权](files.md#授权本机附件)与普通提交相同。沿用上面的计数动作，选未用过的提交号 `B`：

```powershell
global-jr batch submit --config .local/service.yaml --held --id B count hello
global-jr batch status --config .local/service.yaml B
```

首次接管时，服务校验请求、固定绑定并登记队列位置。保存 `id` 和 `submissionId`，核对 `activation.status` 为 `held`、各项为 `paused`。

- **放行**：须由[管理员激活](../operations/queue.md#激活待派发批次)。在此之前服务不计算查重键、不派发、不占额度；重启或 `resume` 也会保留待激活状态。
- **放弃**：执行 `global-jr batch stop --config .local/service.yaml B` 停止整批。待激活期间不能重跑，停止过任一项就不能再激活。

程序提交待激活批次时，查询接口不变：

| 入口 | 提交 | 查询 |
| --- | --- | --- |
| HTTP | `PUT /jobs/{id}/held` | `GET /jobs/{id}` |
| [源码客户端](../../client.ts) | `client.submitHeld(id, request, inputBase?, resolvers?, signal?)` | `client.query(id)` |
| [进程内宿主](../../host/host.ts) | `host.submitHeld(id, request)` | `host.query(id)` |

## 根据回执继续

沿用原连接，在 `global-jr batch` 后选择：

- `status <提交号>` 立即查回执。提交中断或回执与原提交方式不符时，先查原号。
- `wait <提交号>` 等到批次状态不再是 `queued` 或 `running`。
- `list [offset] [limit]` 默认从第 0 项起列出最多 50 批，`limit` 为 1 至 100。

对照原回执核对身份。只有待激活方式提交的批次有 `activation`。

| 回执字段 | 用途 |
| --- | --- |
| 顶层 `id`、`submissionId` | 用提交号 `id` 查单，用 `submissionId` 确认是同一次接管。按原状态重启时接管身份不变，清理后复用提交号会换身份 |
| `items[].id` | 在本单内按项名找结果 |
| `items[].taskId`、`items[].executionId` | 用任务号归并重跑结果，用执行号[查询或控制具体执行](executions.md) |

身份不符时停止。404 表示该服务当前没有记录，连接或授权失败表示查询未成功。以上情况都不能证明上游未受理，勿换号重投。

用[源码客户端](../../client.ts)接续时，已有回执就传 `client.wait(receipt)`，从第一次查询起核对已知的接管、任务和执行身份。只传 `client.wait(id)` 时，从查询结果取得核对依据。

### 逐项判断结果

**结束等待不等于全部结算**。逐项检查 `items`：只有 `done`、`failed`、`cancelled` 是终态。`error` 是定位用的摘要。

| 项的 `status` | 怎样处理 |
| --- | --- |
| `done` | 读取 `result`，需要文件时[按摘要取件](files.md#按摘要取件) |
| `failed`、`cancelled` | 检查失败或取消原因，重跑前先确认允许再次外发 |
| `queued`、`running` | 看插件报告的 `progress` 和服务列出的额度原因 `reasons`。原因为空时另查[前置项](#前置项尚未结束或已失败)和[依赖停发](../operations/recovery.md#管理员恢复) |
| `paused` | 查 `activation.status` 是否[待激活](#待激活)、`pausedBy` 是否有[插队批次](#插队后核对回接)。`resume` 只解除[对应的手动暂停](#暂停停止和重跑) |
| `unconfirmed` | 保留原提交号，核对绑定和[接续依据](../operations/recovery.md#中断后核对)。此时服务拒绝 `rerun` 和整批清理 |

有额度等待原因时，按 `scope` 区分共享池 `shared` 和批内池 `batch`；`paused: true` 时请管理员[查暂停的池](../operations/limits.md#查额度和等待)。

### 插队后核对回接

按插队批 B 的回执核对解除条件：

- [`activation.pause`](../operations/queue.md#插队激活)：一个旧批中 `items` 指定的项等 B **全部结算**。
- [`activation.hold`](../operations/queue.md#指定解除条件)：`executionIds` 指定的旧执行只等 B 中 `until` 指定的执行全部结算。

`unconfirmed` 须先[核对原单](../operations/recovery.md#中断后核对)。回接前，B 和受限旧批都不能清理。

当 `pause.status` 或 `hold.status` 从 `waiting` 变为 `released`，且旧项的 `pausedBy` 中移除了 B，这次等待才算解除（回接）。

回接只解除 B 的限制。其他插队、手动暂停、池暂停和依赖停发仍生效；已撤销的申请、已停止的项和旧顺序不会恢复。

### 前置项尚未结束或已失败

有[同批前置关系](../../../execution/docs/scheduling.md#同批前置关系)时，按原请求找到等待方列出的前置项，再按 `items[].id` 查各项状态：

- **仍在等**：前置项暂停、重试中、等待取消确认或 `unconfirmed` 时，等它结束的项仍可能显示 `queued`。即使 `wait` 已因批次暂停或受理不明而返回，也要先处理前置项，再查原号。
- **已被阻断**：等待方未执行，状态为 `failed`，`error` 指出直接阻断它的前置项。沿该项继续查找失败或取消的原因。被阻断的项已经结算，满足其他项对它的 `observes` 条件。

### 暂停、停止和重跑

先查原回执，核对目标和权限。以下命令接在 `global-jr batch` 后，带上原连接选项。把 `trial` 和 `second` 换成实际的提交号和项名；省略项名时作用于整批。要一起暂停几项、之后分别恢复，用[多选控制](executions.md#一次选择多项执行)。

- `pause trial second` 阻止该项新派发和新增占用。在途动作可继续，共享调用也可为其他未暂停的等待者运行。`resume trial second` 解除该项的手动暂停，`resume trial` 只解除整批暂停。
- `stop trial second` 请求停止一项。确认取消后，观察该项结束的任务仍可继续。整批 `stop` 会阻止所有尚未启动的项，包括清理项。[停止后中断](../operations/recovery.md#保存停止意向后中断)时，按原回执确认是否已经取消。
- `rerun trial second` 为已结算的工作创建新批次和根调用，子调用仍可按键复用。须确认允许再次外发，且原绑定可用、授权有效。[未激活的计划](#待激活)不能重跑。

整批重跑保留前置关系。单项重跑只接受没有前置项的任务；有前置项时，即使它们都已成功，也须[选齐前置一起重跑](executions.md#一次选择多项执行)或重跑整批。可用[本机计数计划](../../examples/count.md#核对重跑范围)对照重跑范围。重跑后按新号查询，原回执不变。

## 续读批次事件

乙查甲的提交，先[连接原服务](#准备与连接)核对 `health.batchEvents: 1`。普通用户和管理员可读，受限上报方不可读。旧服务须在清理前查回执或由甲另存依据。

游标原样传递。宿主通知只提醒本进程，`queueVersion` 标明队列能力，`queue.revision` 校验改序，检查点和增量供恢复执行。

按提交顺序保留最近 **512 条**事件。清理后身份仍可见，提交号勿含秘密。每条含 `sequence`、`cursor`、`id`、`submissionId` 和 `kind`：

- `accepted` 新接管（含待激活、触发和重跑），`activated` 首次放行待激活批次。
- `settled` 整批结算（含失败、取消），`removed` 回执已清理。进度、暂停、改序另查。

### 首次核对或重建现状

**断线前建立起点**，过期后重做（PowerShell）：

1. 只取尾：`$start = (global-jr batch events --config .local/service.yaml | ConvertFrom-Json).cursor`。
2. `global-jr batch list 0 50 --at $start --config .local/service.yaml`。各页用同一游标，偏移每次加 50，核对接管身份。
3. 列齐 `total` 个不同的 `id`，从 `$start` 补读至本轮上界才算同步。

`--at` 只校验集合，放行、结算照常。遇 409（有增删，即使总数不变）、重号、总数不符或过期，重新取尾列全。仍不全则标为待重查。

### 从已处理的位置继续

`global-jr batch events $start --config .local/service.yaml`

从 `$start`（`after`）之后读到首页 `until`（含）。`--limit` 为 1 至 100，默认 50。按序处理 `items`，用事件游标去重。成功后各自保存本页 `cursor`，更新 `$start`。

未到 `until` 时一并保存上界，续页用 `--until` 传回原值。相等即结束本轮，下轮省略。

- 重连后仍只见 A，也要补读。整轮无事件只表示当前分支这段没有约定变化。
- 读到 B，按 `id` [查回执](#根据回执继续)，`submissionId` 相同才用结果。`removed`、404 或同号换单时取不到原结果。
- 窗口前一条的游标仍有效。更早、异源、超前或[分叉](../operations/recovery.md#保存和恢复)的游标或上界报 410。核对目标后[重建现状](#首次核对或重建现状)，缺失历史无法补回。
- 授权、连接或读页失败，排障后从原游标重试。

### 程序入口

仅有完整制品时用上文 CLI 或下表 HTTP。`openClient` 需另备 Node 源码入口 `@just-run/service/client`。

| [客户端](../../client.ts)和[宿主](../../host/host.ts) | HTTP GET |
| --- | --- |
| `batchEventTail()` | `/batch-events` |
| `list(offset, limit, at)` | `/jobs?offset=0&limit=50&at=…` |
| `batchEvents({after, until, limit})` | `/batch-events?after=…`（可加 `until`、`limit`） |

Node 错误看 `statusCode`，不支持时 `code` 为 `UNSUPPORTED_BATCH_EVENTS`。
