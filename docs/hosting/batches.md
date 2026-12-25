# 托管一批请求

服务保存整批请求后返回回执，客户端退出不取消工作。普通提交可立即派发；需核准后才执行就用[待激活提交](#待激活)。**提交中断先连回原服务[查原号](#根据回执继续)**。

- 第一次试跑：[本机计数示例](#本机示例)。长期共享服务时，先[启用实例](../service/instances.md#第一次启动)，再[接入项目](../service/attachments.md)。
- 从项目提交：[调用客户端动作](batch-actions.md)或[将原命令绑定到实例](../execution/overview.md#将原命令绑定到实例)。
- 已有批次：[传入文件与取件](files.md) · [暂停、停止和重跑](#暂停停止和重跑) · [跨提交选择执行](executions.md) · [管理员调整队列](queue.md)。

## 准备与连接

向部署方确认目标、[访问身份](../service/instances.md#区分访问身份)和可用动作。**普通用户也能查询和控制该服务的其他批次并按摘要取件**，每个服务只承载同一数据授权范围。

使用[全局命令](../installation/start.md#运行-jr)，将下例中的实例名、路径或地址和凭据变量名换成实际值，**只选一行**检查已有服务：

```powershell
global-jr service health --instance default --connect-only
global-jr service health --config .local/service.yaml --connect-only
global-jr service health --connect 127.0.0.1:7310 --token-env JR_USER
```

- `--instance` 填[本机配置名](../service/instances.md#选择与启停)。省略目标且请求文件未指定连接时用 `default`。实例可按配置启动，`--connect-only` 只查已运行的进程。
- `--config` 填受信配置路径，从中读取 `listen`。设有 `auth.local: true` 时核对本机身份。默认只连接；获准启动时可加 `--start`，仅在确认连接被拒后启动。
- `--connect` 只连指定地址。跨机时换成部署方提供的受信 HTTPS 入口。`--token-env` 填存放令牌的环境变量名，例如 `JR_USER`；只向已核实的目标发送凭据。

核对返回的 `instance` 是部署方确认的本次进程身份，重启后重新核对。`admin: false` 既可能是可提交的普通用户，也可能是只能上报的受限身份。

提交、续查、取件和控制时，每条命令都要带上相同的目标和凭据选项。[客户端动作](batch-actions.md#客户端动作的输入和回执)另有默认地址。

## 提交新批次

提交前选定并保存唯一的 `id`，省略 `--id` 时由命令生成。用 1 至 128 位英文字母、数字、`-`、`_` 或非首位的点。`trigger-` 加 64 位小写十六进制数留给自动触发。

若需核对接管身份 `submissionId`，上传附件或提交前请管理员[确认服务能力](management.md#检查目标服务)。

记录保留期间，按原号、原内容和原方式（普通或[待激活](#待激活)）重放，返回当前回执。**已激活的批次仍按待激活方式重放**，不会重新挂起。换内容或换方式报 409。内容按服务实际收到的请求判断，忽略对象键顺序，保留数组顺序。

假设部署方已在本机 `default` 开放示例计数动作 `count`。以下用未使用的提交号 `hello-1`；若上一步选择了其他服务，把每行的 `--instance default` 换成原连接选项，动作和输入也按服务实际开放的内容替换。

```powershell
global-jr batch submit --instance default --id hello-1 count hello
global-jr batch status --instance default hello-1
global-jr batch wait --instance default hello-1
```

1. `submit` 返回 `id: "hello-1"` 后保存回执，提交客户端可以退出。
2. `status` 立即查一次，任务可能已经完成。`wait` 按原号等结果，无需再次提交。
3. 对示例计数动作，核对 `items[0].status` 为 `done`、`items[0].result` 为数字 `5`。若暂停、受理不明或执行失败，按[回执继续处理](#根据回执继续)。

`batch submit` 接受[请求文件、标准输入或动作名加字符串](../execution/inputs.md#路径与标准输入)。与 `global-jr run` 不同，它在动作名后仍解析选项。

要给[本机示例](#本机示例)的 `count` 传字面量 `--help`：

```powershell
global-jr batch submit --config .local/service.yaml --id trial-help count '--' --help
```

请求顶层的 `scheduler` 只供 `batch submit` 选连接，与[本批调度条件 `schedule`](../execution/requests.md#调度) 分开。如需在请求中指定连接，以下两种写法选其一：

- `scheduler.config` 相对请求文件解析，须显式传入指向同一文件的 `--config`。
- `scheduler.connect` 指定地址，与 `--config`、`--instance` 互斥。显式 `--connect` 须与它同源；携带 `--inputs` 或 `--token-env` 时必须显式指定。

### 待激活

上传附件或提交前，请管理员[确认目标服务支持待激活](management.md#检查目标服务)。无法确认时停止。**普通提交后再暂停可能已经太迟**。

`--held` 是提交选项，请求正文和[附件授权](files.md#授权本机附件)与普通提交相同。沿用[本机计数服务](#本机示例)，选未用过的提交号 `B`：

```powershell
global-jr batch submit --config .local/service.yaml --held --id B count hello
global-jr batch status --config .local/service.yaml B
```

首次接管时，服务校验请求、固定绑定并登记队列位置。保存 `id` 和 `submissionId`，核对 `activation.status` 为 `held`、各项为 `paused`。

- **放行**：须由[管理员激活](queue.md#激活待派发批次)。在此之前服务不计算查重键、不派发、不占额度；重启或 `resume` 也会保留待激活状态。
- **放弃**：执行 `global-jr batch stop --config .local/service.yaml B` 停止整批。待激活期间不能重跑，停止过任一项就不能再激活。

程序提交待激活批次时，查询接口不变：

| 入口 | 提交 | 查询 |
| --- | --- | --- |
| HTTP | `PUT /jobs/{id}/held` | `GET /jobs/{id}` |
| [源码客户端](../../plugins/just-run/service/client.ts) | `client.submitHeld(id, request, inputBase?, resolvers?, signal?)` | `client.query(id)` |
| 进程内 | `host.submitHeld(id, request)` | `host.query(id)` |

## 根据回执继续

保留原服务和提交回执，续查时核对以下标识：

| 回执字段 | 用途 |
| --- | --- |
| 顶层 `id`、`submissionId` | 用提交号 `id` 查单，用 `submissionId` 确认是同一次接管。按原状态重启时接管身份不变，清理后复用提交号会换身份 |
| `items[].id` | 在本单内按项名找结果 |
| `items[].taskId`、`items[].executionId` | 用任务号归并重跑结果，用执行号[查询或控制具体执行](executions.md) |

只有待激活方式提交的批次有 `activation`。提交中断或回执与提交方式不符时，先查原号。身份不符时停止；404 表示该服务当前没有记录，连接或授权失败表示查询未成功。都不能证明上游未受理，勿换号重投。

沿用原连接，在 `global-jr batch` 后选择：

- `status <提交号>` 立即查回执。
- `wait <提交号>` 等到批次状态不再是 `queued` 或 `running`。
- `list [offset] [limit]` 默认从第 0 项起列出最多 50 批，`limit` 为 1 至 100。

用[源码客户端](../../plugins/just-run/service/client.ts)接续时，已有回执就传 `client.wait(receipt)`，从第一次查询起核对已知的接管、任务和执行身份。只传 `client.wait(id)` 时，从查询结果取得核对依据。

**结束等待不等于全部结算**。逐项检查 `items`：只有 `done`、`failed`、`cancelled` 是终态。`error` 是定位用的摘要。

| 项的 `status` | 怎样处理 |
| --- | --- |
| `queued`、`running` | 看插件报告的 `progress` 和服务列出的额度原因 `reasons`。`scope` 区分共享池 `shared` 和批内池 `batch`；`paused: true` 时请管理员[查暂停的池](limits.md#查额度和等待)。原因为空时另查[前置项](#前置项尚未结束或已失败)和[依赖停发](recovery.md#管理员恢复) |
| `paused` | 先查 `activation.status` 是否[待激活](#待激活)、该项的 `pausedBy` 是否有[插队批次](#插队后核对回接)。`resume trial second` 或整批 `resume trial` 只解除对应的手动暂停 |
| `unconfirmed` | 保留原提交号，核对绑定和[接续依据](recovery.md#中断后核对)。拒绝 `rerun` 和整批清理 |
| `done` | 读取 `result`，需要文件时[按摘要取件](files.md#按摘要取件) |
| `failed`、`cancelled` | 已失败或已取消。重跑前先确认允许再次外发 |

### 插队后核对回接

查插队批 B 的回执。若激活时指定了等待，按回执中的字段核对解除条件：

- [`activation.pause`](queue.md#插队激活)：一个旧批中 `items` 指定的项等 B **全部结算**。
- [`activation.hold`](queue.md#指定解除条件)：`executionIds` 指定的旧执行只等 B 中 `until` 指定的执行全部结算。

范围内的执行都要结算；`unconfirmed` 须先[核对原单](recovery.md#中断后核对)。回接前，B 和受限旧批都不能清理。

当 `pause.status` 或 `hold.status` 从 `waiting` 变为 `released`，且旧项的 `pausedBy` 中移除了 B，这次等待才算解除（回接）。

回接只解除 B 的限制。其他插队、手动暂停、池暂停和依赖停发仍生效；已撤销的申请、已停止的项和旧顺序不会恢复。

### 前置项尚未结束或已失败

有[同批前置关系](../execution/scheduling.md#同批前置关系)时，按原请求找到等待方列出的前置项，再按 `items[].id` 查各项状态：

- **仍在等**：前置项暂停、重试中、等待取消确认或 `unconfirmed` 时，等它结束的项仍可能显示 `queued`。即使 `wait` 已因批次暂停或受理不明而返回，也要先处理前置项，再查原号。
- **已被阻断**：等待方未执行，状态为 `failed`，`error` 指出直接阻断它的前置项。沿该项继续查找失败或取消的原因。被阻断的项已经结算，满足其他项对它的 `observes` 条件。

### 暂停、停止和重跑

以下命令接在 `global-jr batch` 后，沿用原连接和权限。省略项名时作用于整批。要一起暂停几项、之后分别恢复，用[多选控制](executions.md#一次选择多项执行)。

示例借用[本机计数批次](#本机示例)的项名。计数可能很快完成；试暂停或停止时，换成自己尚未结算的批次和项名。

- `pause trial second` 阻止该项新派发和新增占用，在途动作可继续，共享调用也可为其他未暂停的等待者运行。`resume trial second` 解除该项的手动暂停，`resume trial` 只解除整批暂停。
- `stop trial second` 请求停止一项。确认取消后，观察该项结束的任务仍可继续。整批 `stop` 会阻止所有尚未启动的项，包括清理项。[停止后中断](recovery.md#保存停止意向后中断)时，按原回执确认是否已经取消。
- `rerun trial second` 为已结算的工作创建新批次和根调用，子调用仍可按键复用。须确认允许再次外发，且原绑定可用、授权有效。[未激活的计划](#待激活)不能重跑。

单独重跑一项时，该项须没有前置项。也可[选中部分任务及其前置一起重跑](executions.md#一次选择多项执行)。以[计数计划](#一次提交有前置关系的任务)为例，重跑后按新号查结果，原回执不变。

| 重跑范围 | 命令（接在 `global-jr batch` 后） | 结果 |
| --- | --- | --- |
| 整批 | `rerun --config .local/service.yaml plan-1` | 新批次保留原关系 |
| 有前置的单项 | `rerun --config .local/service.yaml plan-1 cleanup` | 拒绝并列出前置项，即使它们都已成功 |
| 无前置的单项 | `rerun --config .local/service.yaml plan-1 prepare` | 新批次只含 `prepare`，不带原关系 |

## 本机示例

本例用配置直接绑定计数动作，适合受信的单用户环境。要试项目接入，请[另建有本机认证的实例](../service/instances.md#第一次启动)。未设 `auth` 时，所有能直连端口的进程都能管理批次和关停服务；[项目接入和动态订阅默认禁用](../service/instances.md#区分访问身份)。

在两个终端准备[全局入口](../installation/start.md#运行-jr)，进入同一空工作目录。用 `serve` 和 `--config`，无需创建具名实例。

1. 运行 `global-jr check`，从 `readme` 所在目录取文件。缺少该字段时改用同版完整资料。
2. 复制 [`examples/batch.yaml`](../../examples/batch.yaml) 和 [`examples/plugins/count.mjs`](../../examples/plugins/count.mjs)，保留相对路径。只试[同批前置](#一次提交有前置关系的任务)时可沿用[离线预览](../execution/scheduling.md#离线预览计数示例)的目录和计数模块。
3. 选空闲回环端口，新建 `.local/service.yaml`。`state`、`log` 和 `module` 相对配置文件解析。

```yaml
listen: '127.0.0.1:7310'
state: jobs.json
log: access.log
init:
  limits: {cpu: 2}
  plugins:
    count: {module: ../examples/plugins/count.mjs, version: '1', uses: {cpu: 1}}
```

**终端一**：前台运行 `global-jr serve .local/service.yaml`。只有看到 `started: true` 才继续，记下 `instance` 并保持运行。若返回 `started: false` 或报端口占用，换空闲端口重试，不要向原端口提交或发送关停命令。

**终端二**：先运行 `global-jr service health --config .local/service.yaml --connect-only`，核对 `instance` 与终端一相同。

确认后再提交。请求文件相对当前工作目录读取。重复练习前把各行的 `trial` 一起换成新号。

```powershell
global-jr batch submit --config .local/service.yaml --id trial examples/batch.yaml
global-jr batch wait --config .local/service.yaml trial
global-jr batch status --config .local/service.yaml trial
```

`submit` 返回 `id: "trial"` 表示服务已接管。按 `items` 中的 `id` 核对 `wait` 的结果：`first` 和 `second` 都应为 `done`，`result` 分别是 5 和 6。`status` 可在客户端退出后单独续查。提交中断时也先用它[查原号](#根据回执继续)。

可以继续试[同批前置](#一次提交有前置关系的任务)、[用动作提交](batch-actions.md)或[改序与插队](queue.md#试跑改序和等待)。试完再核对一次进程身份，用 `global-jr service shutdown --config .local/service.yaml` 关闭自己的实例，确认返回 `closed: true`。

### 一次提交有前置关系的任务

先[保存并预览 `relations.yaml`](../execution/scheduling.md#离线预览计数示例)，再按[本机示例](#本机示例)确认计数服务已启动。以下示例用 `plan-1` 作为本次提交号。若已用过，提交前选定并记录新号，两条命令一起替换。

```powershell
global-jr batch submit --config .local/service.yaml --id plan-1 relations.yaml
global-jr batch wait --config .local/service.yaml plan-1
```

收到 `id: "plan-1"` 的回执后，客户端即可退出。服务会自行派发后续项，稍后可在原目录单独执行第二条命令。

按 `items[].id` 查结果：正常完成时五项均为 `done`，`prepare`、`first`、`second`、`cleanup`、`next` 的 `result` 依次为 2、5、6、3、4。

**按同一计划判断失败的影响**：若 `prepare` 成功而 `first` 失败，`next` 会立即[被阻断](#前置项尚未结束或已失败)。`second` 仍可继续；等两项工作都结束，`cleanup` 仍可执行。若失败的是 `prepare`，`cleanup` 也会被阻断。
