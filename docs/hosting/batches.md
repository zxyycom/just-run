# 托管一批请求

托管服务保存整批请求后返回回执。客户端可以退出，服务继续执行。**提交中断或已有提交号时，先连回原服务查原号**。停止等待不会取消工作。

| 你要做什么 | 从这里开始 |
| --- | --- |
| 提交和查询 | [选连接](#准备与连接) → [用终端提交](#提交新批次)或[用动作提交](#用动作提交和查询) → [按回执处理](#根据回执继续) |
| 先交请求，稍后再派发 | [提交待激活批次](#待激活) → [管理员激活](management.md#激活待派发批次) |
| 改变尝试次序或严格等待 | [移动申请](management.md#跨批调整派发顺序)只改次序；指定旧项等新批结算用[插队激活](management.md#插队激活) → [核对回接](#插队后核对回接) |
| 第一次试跑 | [本机计数服务](#本机示例) · [一次提交有前置关系的任务](#一次提交有前置关系的任务) |
| 传文件或取结果 | [核准本机输入](files.md#授权本机附件) · [按摘要取件](files.md#按摘要取件) |
| 沿用项目命令或在自己的进程执行 | [将原命令绑定到实例](../execution/overview.md#将原命令绑定到实例) · 受信管理程序[只申请共享额度](limits.md#在外部进程执行只申请共享额度) |
| 部署或换版 | [启动空实例](../service/instances.md#第一次启动) → [接入项目](../service/attachments.md)或[逐个绑定动作](management.md#激活项目动作)；已有实例先看[升级和回退](recovery.md#升级和回退) |
| 管理服务 | [检查服务和权限](management.md) · [调额与撤销等待](limits.md) · [自动触发和上报](events.md) · [停发与恢复](recovery.md) · [保存和恢复](recovery.md#保存和恢复) |

## 准备与连接

终端操作先用 `global-jr service health --connect-only` 加上实际目标和凭据选项，核对进程身份 `instance` 和管理权限 `admin`。`global-jr batch` 和 `global-jr service` 的连接选项中，`--instance`、`--connect`、`--config` 最多选一个。提交、取件、续查和控制用同一目标。

| 连接方式 | 行为 |
| --- | --- |
| `--instance 名称` | 选择当前环境中[已配置的实例](../service/instances.md#选择与启停)，按配置决定是否按需启动。加 `--connect-only` 禁止启动 |
| `--connect 地址` | 只连明确提供的目标，如 `127.0.0.1:7310` |
| `--config .local/service.yaml` | 从受信服务配置读取 `listen`，默认只连接。配置为 `auth.local: true` 时核对本机身份 |
| `--config .local/service.yaml --start` | 优先复用已有服务，仅在确认拒绝连接时按配置启动 |

终端和请求文件都未指定目标时，终端用具名实例 `default`，不会猜测端口。[客户端动作](#用动作提交和查询)有自己的连接默认值。

具名实例从该 `JR_HOME` 已启用的全局 JR 启动。要让按需启动的进程自动停止，须[显式开启空闲退出](../service/instances.md#显式开启空闲退出)。重启后核实新的进程身份，仍按原实例、原编号续查。

共享环境只向受信目标发送凭据。客户端用 `--token-env JR_USER` 指定普通令牌的环境变量名；跨机连接须用部署方提供的受信 HTTPS 入口和 `--token-env`。**普通用户也能查询和控制该服务的其他批次并按摘要取件**，每个服务只承载同一数据授权范围。[管理员与受限上报方](../service/instances.md#区分访问身份)的权限另配。

## 提交新批次

提交前选定并保存唯一的 `id`。用 1 至 128 位英文字母、数字、`-`、`_` 或非首位的点；不要使用自动触发保留的 `trigger-` 加 64 位小写十六进制数。命令行省略 `--id` 时自动生成。记录保留期间，同号、同内容、同提交方式（普通或[待激活](#待激活)）返回原批次的当前回执；换内容或换方式报 409。服务按实际收到的请求判断。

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

需要先交齐请求、核准后才派发时，用 `--held`。凡是依赖接管身份或待激活流程，都要在上传附件或提交前请管理员[核对目标服务的 `queueVersion`](management.md#检查目标服务)。无法确认时停止，**不要先普通提交再暂停**，动作可能已经启动。

只试待激活时，沿用[本机计数服务](#本机示例)，选一个未用过的提交号 `B`。要同时试改序和严格等待，改从[两批计数示例](management.md#试跑改序和等待)开始。

```powershell
global-jr batch submit --config .local/service.yaml --held --id B count hello
global-jr batch status --config .local/service.yaml B
```

也可用[源码客户端](../../src/client.ts)或进程内宿主。请求正文和[附件授权](files.md#授权本机附件)与普通提交相同，`--held` 是提交选项，不写入请求正文。

| 操作 | 源码客户端 / 宿主 | HTTP |
| --- | --- | --- |
| 只接管 | `client.submitHeld(id, request, inputBase?, resolvers?, signal?)` / `host.submitHeld(id, request)` | `PUT /jobs/{id}/held` |
| 查原单 | `client.query(id)` / `host.query(id)` | `GET /jobs/{id}` |

- **首次接管**：服务校验请求并固定绑定。保存回执的 `id` 和 `submissionId`，核对 `activation.status` 为 `held`、各项为 `paused`。可以在队列中安排位置，但不求共享键、不发执行票、不占额度。重启或 `resume` 都不会派发，须由[管理员激活](management.md#激活待派发批次)。
- **放弃计划**：待激活期间不能 `rerun`。停止过任一项就不能再激活；要放弃整批，沿用原连接执行 `global-jr batch stop --config .local/service.yaml B`。
- **回包丢失**：先按原号查询，核对接管身份。按[原方式重放](#提交新批次)不会把已激活的批次重新挂起。身份不符时停止，勿换号重投。

## 根据回执继续

保存原服务和回执的 `id`、`submissionId`。`id` 是查单用的提交号；`submissionId` 标识这次接管，按原状态重启不变，清理后复用同号会改变。两种提交都有这两个字段，只有待激活方式提交的批次才有 `activation`。

**提交中断先查原号**，沿用原服务和原绑定。404 表示该服务当前没有记录，连接或授权失败表示查询未成功；两者都不能证明上游未受理。先核实原单，再为改过输入或发布目标的请求另取新号。

以下命令接在 `global-jr batch` 后，沿用原连接和权限。`list` 默认从第 0 项起列出最多 50 批；`list 0 20` 从第 0 项起列出最多 20 批（`limit` 为 1 至 100），`status trial` 立即查回执。`wait trial` 在批次状态不再是 `queued` 或 `running` 时返回。

**结束等待不等于全部结算**。逐项检查 `items`：只有 `done`、`failed`、`cancelled` 是终态。错误摘要用于定位，不是插件抛出的原始异常。客户端的 `batch wait` 只查回执，不是[动作申请额度](../plugins/usage.md#占用失败与接续)。

| 项的 `status` | 怎样处理 |
| --- | --- |
| `queued`、`running` | 看插件报告的 `progress` 和 `reasons`。额度限制看 `scope`（`shared` 或 `batch`）；`paused: true` 时请管理员[查暂停的池](limits.md#查额度和等待)。依赖停发时 `reasons` 可为空，另[查 `faults`](recovery.md#管理员恢复) |
| `paused` | 手动暂停用 `resume trial second` 或整批 `resume trial`。另查[待激活](#待激活)的 `activation.status` 和[插队暂停](#插队后核对回接)的 `items[].pausedBy`；`resume` 只解除对应的手动暂停 |
| `unconfirmed` | 保留原提交号，核对绑定和[接续依据](recovery.md#中断后核对)。拒绝 `rerun` 和整批清理 |
| `done` | 读取 `result`，需要文件时[按摘要取件](files.md#按摘要取件) |
| `failed`、`cancelled` | 已失败或已取消。重跑前先确认允许再次外发 |

### 插队后核对回接

[插队激活](management.md#插队激活)让旧批 A 的指定项等新批 B **全部结算**。回接是宿主自动解除这一次暂停，客户端不必在线。按原号查两批：

- **B**：`activation.pause` 记录 A 的接管身份和项名。看 `activation.pause.status`：`waiting` 表示仍在等待，`released` 表示已回接。即使 B 有失败项，也要等每项都为 `done`、`failed` 或 `cancelled`；`unconfirmed` 不算结算。回接前不能清理两批。
- **A**：`items[].pausedBy` 列出仍暂停该项的插队批号。B 回接只移除 B，不解除其他插队、手动暂停、池暂停或依赖停发，也不恢复已撤销的申请、已停止的项或旧顺序。

只改序的激活没有 `activation.pause`，不需要回接。若 B 一直未确认，按[中断后核对](recovery.md#中断后核对)查原单，不拿子调用结果代替父项结算。

### 前置项尚未结束或已失败

有[同批前置关系](../execution/scheduling.md#同批前置关系)时，按原请求找到等待方列出的前置项，再按 `items[].id` 查各项状态：

- **仍在等**：前置项暂停、重试中、等待取消确认或 `unconfirmed` 时，等它结束的项仍可能显示 `queued`。即使 `wait` 已因批次暂停或受理不明而返回，也要先处理前置项，再查原号。
- **已被阻断**：等待方未执行，状态为 `failed`，`error` 指出直接阻断它的前置项。沿该项继续查找失败或取消的原因。被阻断的项已经结算，满足其他项对它的 `observes` 条件。

### 暂停、停止和重跑

以下命令接在 `global-jr batch` 后，沿用原连接和权限。省略项名时作用于整批：

- `pause trial second` 阻止新派发和新增占用，不中止运行中的动作。共享调用只有在所有当前等待者都暂停时才受阻。恢复整批不会解除逐项暂停，也不会恢复管理员暂停的池。
- `stop trial second` 请求停止一项。等确认取消后，观察该项结束的任务仍可继续。整批 `stop` 会阻止所有尚未启动的项，包括清理项。若[保存停止意向后中断](recovery.md#保存停止意向后中断)，重启只补撤能核实的独占初次排队票。按原回执确认结算，不能凭停止意向解除插队暂停。
- `rerun trial second` 为已结算的工作创建新批次和根调用。[未激活的计划](#待激活)不能重跑。单独重跑一项时，该项须没有前置项。原绑定须可用且授权仍有效，子调用仍可按键复用。动态接入的动作换版或退出后，旧回执仍可查，重跑不能恢复已撤销的权限。

以[计数计划](#一次提交有前置关系的任务)为例，先取得重跑授权，确认所选项都已结算。重跑成功后按返回的新号查结果，原回执不变。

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

在第二个终端选择[有前置关系的批次](#一次提交有前置关系的任务)，或按下面的命令试跑普通批次。下文的固定提交号只用于一次试跑，重复练习前请换新号。所有示例试完后，用 `global-jr service shutdown --config .local/service.yaml` 关闭自己启动的实例。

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

在其他 JR 项目里用 [`request` 和 `query`](../../plugins/just-run/service/jr.yaml) 直接取得回执对象。Python、Rust 用[语言客户端](../service/clients.md)；Node 可用[程序接口](../../packages/runtime/README.md)。`global-jr batch` 把回执打印到终端，命令动作返回 `{stdout, stderr, exitCode}`。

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

本地预览只检查 `$svc.request` 的外层调用。提交[有前置关系的批次](#一次提交有前置关系的任务)时，把 `request` 的值换成 `relations.yaml` 的完整内容（含 `tasks` 和 `schedule`），并使用新提交号。若改用 `batch submit`，只交内层业务请求文件。

| 需求 | 输入与返回 |
| --- | --- |
| 提交新工作 | `$svc.request` 必填 `id` 和普通请求对象 `request`，不传文件名。省略 `wait` 时，服务接管后就返回 |
| 查询原单 | `run: {$svc.query: {config: ../.local/service.yaml, id: trial-text}}` 立即查原号，不传请求正文 |
| 等待原单 | 两个动作都可以在 `id` 旁写 `wait: true`。客户端查到批次不再是 `queued` 或 `running` 就返回，不改变提交内容 |

`request`、`query` 和[事件客户端动作](events.md#从请求上报)只连接已有服务：

- `config` 相对**调用时的工作目录**读取，与 `connect` 二选一。均省略时连 `127.0.0.1:7310`，不查具名实例。
- 只向受信目标发送凭据。动作不会取用本机管理密钥。仅设 `auth.local: true` 的实例要先由部署方[增配令牌身份](../service/instances.md#区分访问身份)，再用 `tokenEnv` 指定变量名。提交和查询用普通身份即可。

`request` 只做普通提交，不能用它重放[待激活提交](#待激活)；已有提交号可用 `query` 查回执。内层请求不接受 `scheduler`，动作不能授权[补传文件](files.md#授权本机附件)。

连接、授权或协议错误会使动作失败；查到失败项仍是一次成功查询。按[回执状态](#根据回执继续)逐项处理。试完返回工作目录关闭示例服务。换项目续查和切换回调见[离线排序示例](../../examples/README.md#两个项目共用一次提交)。
