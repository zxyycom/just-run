# 托管一批请求

托管服务保存整批请求后返回回执。普通提交可立即派发，需核准后才执行就用[待激活提交](#待激活)。客户端退出不取消工作。**提交中断先连回原服务[查原号](#根据回执继续)**。

| 你要做什么 | 从这里开始 |
| --- | --- |
| 提交和查询 | [选连接](#准备与连接) → [用终端提交](#提交新批次)或[用动作提交](#用动作提交和查询) → [按回执处理](#根据回执继续) |
| 暂停、恢复、停止或重跑 | [按整批或单项控制](#暂停停止和重跑) · [按执行号多选，可跨提交](executions.md) |
| 改序或让旧项等新批的全部或指定项结算 | 管理员[调整队列和激活批次](queue.md) → 提交方[核对回接](#插队后核对回接) |
| 第一次试跑 | [本机计数服务](#本机示例) · [一次提交有前置关系的任务](#一次提交有前置关系的任务) |
| 传文件或取结果 | [核准本机输入](files.md#授权本机附件) · [按摘要取件](files.md#按摘要取件) |
| 沿用项目命令或在自己的进程执行 | [将原命令绑定到实例](../execution/overview.md#将原命令绑定到实例) · 受信管理程序[只申请共享额度](limits.md#在外部进程执行只申请共享额度) |
| 部署或换版 | [启动空实例](../service/instances.md#第一次启动) → [接入项目](../service/attachments.md)或[逐个绑定动作](management.md#激活项目动作)；已有实例先看[升级和回退](recovery.md#升级和回退) |
| 管理服务 | [检查服务和权限](management.md) · [调额与撤销等待](limits.md) · [自动触发和上报](events.md) · [停发与恢复](recovery.md) |

## 准备与连接

终端先用 `global-jr service health --connect-only` 加目标和凭据选项，核对进程身份 `instance` 和管理权限 `admin`。提交、取件、续查和控制沿用同一目标。`global-jr batch`、`global-jr execution` 和 `global-jr service` 的连接方式任选一种：

| 连接方式 | 行为 |
| --- | --- |
| `--instance 名称` | 选择当前环境中[已配置的实例](../service/instances.md#选择与启停)，按配置决定是否按需启动。加 `--connect-only` 禁止启动 |
| `--connect 地址` | 只连明确提供的目标，如 `127.0.0.1:7310` |
| `--config .local/service.yaml` | 从受信服务配置读取 `listen`，默认只连接。配置为 `auth.local: true` 时核对本机身份 |
| `--config .local/service.yaml --start` | 优先复用已有服务，仅在确认拒绝连接时按配置启动 |

终端和请求文件都未指定目标时用具名实例 `default`。[客户端动作](#用动作提交和查询)另有默认地址。实例重启后核实新进程身份，仍按原实例、原编号续查。

共享环境只向受信目标发送凭据。客户端用 `--token-env JR_USER` 指定普通令牌的环境变量名；跨机连接须用部署方提供的受信 HTTPS 入口和 `--token-env`。**普通用户也能查询和控制该服务的其他批次并按摘要取件**，每个服务只承载同一数据授权范围。[管理员与受限上报方](../service/instances.md#区分访问身份)的权限另配。

## 提交新批次

提交前选定并保存唯一的 `id`，省略 `--id` 时由命令生成。用 1 至 128 位英文字母、数字、`-`、`_` 或非首位的点。`trigger-` 加 64 位小写十六进制数留给自动触发。若需用回执的 `submissionId` 核对接管身份，上传附件或提交前先请管理员[确认服务能力](management.md#检查目标服务)。

记录保留期间，按原号、原内容和原方式（普通或[待激活](#待激活)）重放，返回当前回执。**已激活的批次仍按待激活方式重放**，不会重新挂起。换内容或换方式报 409。内容按服务实际收到的请求判断，忽略对象键顺序，保留数组顺序。

例如，部署方已在默认实例开放 `count`，要提交字符串 `hello` 并等结果。确认 `hello-1` 尚未用过，先提交一次，再按同一编号查询：

```powershell
global-jr batch submit --id hello-1 count hello
global-jr batch status hello-1
global-jr batch wait hello-1
```

`batch submit` 接受[请求文件、标准输入或动作名加字符串](../execution/inputs.md#路径与标准输入)。与 `global-jr run` 不同，它在动作名后仍解析选项。要给[本机示例](#本机示例)的 `count` 传字面量 `--help`，用 `global-jr batch submit --config .local/service.yaml --id trial-help count '--' --help`。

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

程序提交用 `PUT /jobs/{id}/held`、[源码客户端](../../src/client.ts)的 `client.submitHeld(id, request, inputBase?, resolvers?, signal?)` 或进程内的 `host.submitHeld(id, request)`。查询仍用 `GET /jobs/{id}`、`client.query(id)` 或 `host.query(id)`。

## 根据回执继续

保留原服务和提交回执，续查时核对以下标识：

| 回执字段 | 用途 |
| --- | --- |
| 顶层 `id`、`submissionId` | 用提交号 `id` 查单，用 `submissionId` 确认是同一次接管。按原状态重启时接管身份不变，清理后复用提交号会换身份 |
| `items[].id` | 在本单内按项名找结果 |
| `items[].taskId`、`items[].executionId` | 用任务号归并重跑结果，用执行号[查询或控制具体执行](executions.md) |

只有待激活方式提交的批次有 `activation`。提交中断或回执与提交方式不符时，先查原号。身份不符时停止；404 表示该服务当前没有记录，连接或授权失败表示查询未成功。都不能证明上游未受理，勿换号重投。

在 `global-jr batch` 后加 `status trial` 立即查回执，或用 `wait trial` 等到批次状态不再是 `queued` 或 `running`。分页查看用 `list [offset] [limit]`，默认从第 0 项起列出最多 50 批，`limit` 为 1 至 100。

用[源码客户端](../../src/client.ts)接续时，已有回执就传 `client.wait(receipt)`，从第一次查询起核对已知的接管、任务和执行身份。只传 `client.wait(id)` 时，从查询结果取得核对依据。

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

等到指定范围内的执行都已结算；`unconfirmed` 须先[核对原单](recovery.md#中断后核对)。`pause.status` 或 `hold.status` 从 `waiting` 变为 `released`，旧项的 `pausedBy` 中移除 B，表示这次等待已解除（回接）。回接前，B 和受限旧批都不能清理。

回接只解除 B 的限制。其他插队、手动暂停、池暂停和依赖停发仍生效；已撤销的申请、已停止的项和旧顺序不会恢复。

### 前置项尚未结束或已失败

有[同批前置关系](../execution/scheduling.md#同批前置关系)时，按原请求找到等待方列出的前置项，再按 `items[].id` 查各项状态：

- **仍在等**：前置项暂停、重试中、等待取消确认或 `unconfirmed` 时，等它结束的项仍可能显示 `queued`。即使 `wait` 已因批次暂停或受理不明而返回，也要先处理前置项，再查原号。
- **已被阻断**：等待方未执行，状态为 `failed`，`error` 指出直接阻断它的前置项。沿该项继续查找失败或取消的原因。被阻断的项已经结算，满足其他项对它的 `observes` 条件。

### 暂停、停止和重跑

以下命令接在 `global-jr batch` 后，沿用原连接和权限。省略项名时作用于整批。要一起暂停几项、之后分别恢复，用[多选控制](executions.md#一次选择多项执行)。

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

本例用配置直接绑定计数动作，适合受信的单用户环境。未设 `auth` 时，所有能直连端口的进程都能管理批次和关停服务；[项目接入和动态订阅默认禁用](../service/instances.md#区分访问身份)。

准备好[全局入口](../installation/start.md#运行-jr)。普通批次从本版 README 所在目录复制 [`examples/batch.yaml`](../../examples/batch.yaml) 和 [`examples/plugins/count.mjs`](../../examples/plugins/count.mjs) 到空工作目录，保留相对路径。只试[有前置关系的批次](#一次提交有前置关系的任务)时，沿用[离线预览](../execution/scheduling.md#离线预览计数示例)的工作目录和文件。

在两个终端进入同一工作目录。创建 `.local/` 目录，新建 `.local/service.yaml`，选用空闲回环端口和未使用的状态文件：

```yaml
listen: '127.0.0.1:7310'
state: jobs.json
log: access.log
init:
  limits: {cpu: 2}
  plugins:
    count: {module: ../examples/plugins/count.mjs, version: '1', uses: {cpu: 1}}
```

在一个终端前台运行 `global-jr serve .local/service.yaml`。`started: false` 表示端口已有服务，请换用空闲端口重试。确认 `started: true` 后保持运行。

在第二个终端试跑普通批次（下例）、[同批前置](#一次提交有前置关系的任务)或[改序与插队](queue.md#试跑改序和等待)。重复练习前换新号。试完用 `global-jr service shutdown --config .local/service.yaml` 关闭自己的实例。

```powershell
global-jr batch submit --config .local/service.yaml --id trial examples/batch.yaml
global-jr batch wait --config .local/service.yaml trial
global-jr batch status --config .local/service.yaml trial
```

`submit` 返回 `id: "trial"` 表示服务已接管。核对 `wait` 返回的 `items`：`first` 和 `second` 都应为 `done`，`result` 分别是 5 和 6。

### 一次提交有前置关系的任务

先[保存并预览 `relations.yaml`](../execution/scheduling.md#离线预览计数示例)，再按[本机示例](#本机示例)确认计数服务已启动。以下示例用 `plan-1` 作为本次提交号。若已用过，提交前选定并记录新号，两条命令一起替换。

```powershell
global-jr batch submit --config .local/service.yaml --id plan-1 relations.yaml
global-jr batch wait --config .local/service.yaml plan-1
```

收到 `id: "plan-1"` 的回执后，客户端即可退出。服务会自行派发后续项，稍后可在原目录单独执行第二条命令。按 `items[].id` 查结果：正常完成时五项均为 `done`，`prepare`、`first`、`second`、`cleanup`、`next` 的 `result` 依次为 2、5、6、3、4。

**按同一计划判断失败的影响**：若 `prepare` 成功而 `first` 失败，`next` 会立即[被阻断](#前置项尚未结束或已失败)。`second` 仍可继续；等两项工作都结束，`cleanup` 仍可执行。若失败的是 `prepare`，`cleanup` 也会被阻断。

## 用动作提交和查询

在其他 JR 项目里用 [`request` 和 `query`](../../plugins/just-run/service/jr.yaml) 直接取得回执对象。`request` 只做普通提交，`query` 也能查[待激活批次](#待激活)。`global-jr batch` 对应的命令动作返回 `{stdout, stderr, exitCode}`。Python、Rust 用[语言客户端](../service/clients.md)；Node 可用[程序接口](../../packages/runtime/README.md)。

沿用[本机计数服务](#本机示例)。从完整发行版复制 `plugins/just-run/service/` 到工作目录，保留原布局，目录内应有 `jr.yaml` 和 `actions.mjs`。新建 `app/jr.yaml`：

```yaml
plugins:
  svc: ../plugins/just-run/service/jr.yaml
```

将以下请求保存为 `app/send.yaml`：

```yaml
run:
  $svc.request:
    config: ../.local/service.yaml
    id: trial-text
    wait: true
    request:
      run: {$count: hello}
```

进入 `app/`，用 `global-jr preview send.yaml` 核对外层动作和输入，再用 `global-jr run send.yaml` 提交。返回数组首项的 `result` 是回执，`id` 为 `trial-text`，其中 `items[0].status` 为 `done`，`items[0].result` 为 `5`。

本地预览只检查外层调用。提交[有前置关系的批次](#一次提交有前置关系的任务)时，把 `request` 换成 `relations.yaml` 的完整内容并使用新号。改用 `batch submit` 时只交内层请求文件。

### 客户端动作的输入和回执

| 需求 | 输入与返回 |
| --- | --- |
| 提交新工作 | `$svc.request` 必填 `id` 和普通请求对象 `request`，不传文件名。内层请求不接受 `scheduler`，动作不能授权[补传文件](files.md#授权本机附件)。省略 `wait` 时，服务接管后就返回 |
| 查询原单 | `run: {$svc.query: {config: ../.local/service.yaml, id: trial-text}}` 立即查原号，不传请求正文 |
| 等待原单 | 两个动作都可以在 `id` 旁写 `wait: true`。客户端查到批次不再是 `queued` 或 `running` 就返回，不改变提交内容 |

`request`、`query`、[执行控制动作](executions.md#程序入口)和[事件客户端动作](events.md#从请求上报)只连接已有服务：

- `config` 相对**调用时的工作目录**读取，与 `connect` 二选一。均省略时连 `127.0.0.1:7310`，不查具名实例。
- 只向受信目标发送凭据。动作不会取用本机管理密钥。仅设 `auth.local: true` 的实例要先由部署方[增配令牌身份](../service/instances.md#区分访问身份)，再用 `tokenEnv` 指定变量名。提交和查询用普通身份即可。

连接、授权或协议错误会使动作失败；查到失败项仍是一次成功查询。按[回执状态](#根据回执继续)逐项处理，试完返回工作目录关闭示例服务。跨项目续查和切换回调见[离线排序示例](../../examples/README.md#两个项目共用一次提交)。
