# 托管一批请求

托管服务保存整批请求后返回回执。客户端可以退出，也可以等待同一批工作。**已有提交号时先查原单**，停止等待不会取消已接管的工作。

- 只托管项目中的某个动作：[将原命令绑定到实例](how-it-works.md#将原命令绑定到实例)。业务留在自己的进程且需与服务共用额度：[申请外部额度](#在外部进程执行只申请共享额度)。
- 使用已有服务：[选择连接](#准备与连接) → 用 `global-jr batch` 或[客户端动作](#用动作提交和查询)提交 → [按回执继续](#根据回执继续)。另见[一次提交有前置关系的任务](#一次提交有前置关系的任务)、[传入文件与取件](#传入文件与取件)。
- 部署服务：[启动空实例](instances.md) → [接入项目、订阅和上报](attachments.md)。也可以[从已有配置启动](#本机示例)。另见[自动触发](#自动触发)、[管理服务](#管理服务)和[保存与恢复](#保存和恢复)。

## 准备与连接

以下选项用于终端的 `global-jr batch` 和 `global-jr service` 连接操作。`--instance`、`--connect`、`--config` 最多选一个。给 `global-jr service health --connect-only` 加上实际目标和凭据选项，核对进程身份 `instance` 和权限 `admin`。提交、查询和控制都要连回同一服务。

| 连接方式 | 行为 |
| --- | --- |
| `--instance 名称` | 选择当前环境中[已配置的实例](instances.md#选择与启停)，按配置决定是否按需启动。加 `--connect-only` 禁止启动 |
| `--connect 地址` | 只连明确提供的目标，如 `127.0.0.1:7310` |
| `--config .local/service.yaml` | 从受信服务配置读取 `listen`，默认只连接。配置为 `auth.local: true` 时核对本机身份 |
| `--config .local/service.yaml --start` | 优先复用已有服务，仅在确认拒绝连接时按配置启动 |

终端和请求文件都未指定目标时，终端用具名实例 `default`，不会猜测端口。[客户端动作](#用动作提交和查询)有自己的连接默认值。

具名实例从该 `JR_HOME` 已启用的全局 JR 启动。要让按需启动的进程自动停止，须[显式开启空闲退出](instances.md#显式开启空闲退出)。重启后核实新的进程身份，仍按原实例、原编号续查。

请求顶层的 `scheduler` 只供 `batch submit` 选连接，与[本批调度条件 `schedule`](request-syntax.md#调度) 分开。如需在请求中指定连接，以下两种写法选其一：

- `scheduler.config` 相对请求文件解析，须显式传入指向同一文件的 `--config`。
- `scheduler.connect` 指定地址，与 `--config`、`--instance` 互斥。显式 `--connect` 须与它同源；携带 `--inputs` 或 `--token-env` 时必须显式指定。

共享环境可在服务配置顶层加 `auth: {tokenEnv: JR_USER, adminTokenEnv: JR_ADMIN}`，服务进程从环境取得不同的值。客户端用 `--token-env JR_USER` 或 `--token-env JR_ADMIN` 选择权限。每个服务只承载同一数据授权范围，普通用户也能查询和控制该服务的其他批次。跨机器连接由部署方提供受信 HTTPS 入口，客户端必须指定 `--token-env`。

## 本机示例

本例用配置直接绑定计数动作，适合受信的单用户环境。未设 `auth` 时，所有能直连端口的进程都能管理批次和关停服务；[项目接入和动态订阅默认禁用](instances.md#管理输入和受限上报)。

准备好[全局入口](installation.md#运行-jr)。普通批次从本版 README 所在目录复制 [`examples/batch.yaml`](../examples/batch.yaml) 和 [`examples/plugins/count.mjs`](../examples/plugins/count.mjs) 到空工作目录，保留相对路径。只试[有前置关系的批次](#一次提交有前置关系的任务)时，沿用[离线预览](request-syntax.md#离线预览计数示例)的工作目录和文件。

在两个终端进入同一工作目录。新建 `.local/service.yaml`，选用空闲回环端口：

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

在第二个终端选择[有前置关系的批次](#一次提交有前置关系的任务)，或按下面的命令试跑普通批次。所有示例试完后，用 `global-jr service shutdown --config .local/service.yaml` 关闭自己启动的实例。

```powershell
global-jr batch submit --config .local/service.yaml --id trial examples/batch.yaml
global-jr batch wait --config .local/service.yaml trial
global-jr batch status --config .local/service.yaml trial
```

`submit` 返回 `id: "trial"` 表示服务已接管。核对 `wait` 返回的 `items`：`first` 和 `second` 都应为 `done`，`result` 分别是 5 和 6。

### 一次提交有前置关系的任务

先[保存并预览 `relations.yaml`](request-syntax.md#离线预览计数示例)，再按[本机示例](#本机示例)确认计数服务已启动。以下示例用 `plan-1` 作为本次提交号。若已用过，提交前选定并记录新号，两条命令一起替换。

```sh
global-jr batch submit --config .local/service.yaml --id plan-1 relations.yaml
global-jr batch wait --config .local/service.yaml plan-1
```

收到 `id: "plan-1"` 的回执后，客户端即可退出。服务会自行派发后续项，稍后可在原目录单独执行第二条命令。按 `items[].id` 查结果：正常完成时五项均为 `done`，`prepare`、`first`、`second`、`cleanup`、`next` 的 `result` 依次为 2、5、6、3、4。

**按同一计划判断失败的影响**：若 `prepare` 成功而 `first` 失败，`next` 会立即[被阻断](#前置项尚未结束或已失败)。`second` 仍可继续；等两项工作都结束，`cleanup` 仍可执行。若失败的是 `prepare`，`cleanup` 也会被阻断。

## 用动作提交和查询

在其他 JR 项目里用 [`request` 和 `query`](../plugins/just-run/service/jr.yaml) 直接取得回执对象。Python、Rust 用[语言客户端](clients.md)；Node 可用[程序接口](../packages/runtime/README.md)。`global-jr batch` 把回执打印到终端，命令动作返回 `{stdout, stderr, exitCode}`。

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

`request`、`query` 和[事件客户端动作](attachments.md#从请求上报)只连接已有服务：

- `config` 相对**调用时的工作目录**读取，与 `connect` 二选一。均省略时连 `127.0.0.1:7310`，不查具名实例。
- 只向受信目标发送凭据。动作不会取用本机管理密钥。仅设 `auth.local: true` 的实例要先由部署方[增配令牌身份](instances.md#管理输入和受限上报)，再用 `tokenEnv` 指定变量名。提交和查询用普通身份即可。

`request` 的内层请求不接受 `scheduler`；动作不能授权[补传文件](#传入文件与取件)。

连接、授权或协议错误会使动作失败；查到失败项仍是一次成功查询。按[回执状态](#根据回执继续)逐项处理。试完返回工作目录关闭示例服务。换项目续查和切换回调见[离线排序示例](../examples/README.md#两个项目共用一次提交)。

## 根据回执继续

`batch submit` 接受[请求文件、标准输入或动作名加字符串](request-syntax.md#路径与标准输入)。与 `global-jr run` 不同，它在动作名后仍解析选项。要给本机示例的 `count` 传字面量 `--help`，用 `global-jr batch submit --config .local/service.yaml --id trial-help count '--' --help`。

提交前选定并保存唯一的 `id`。用 1 至 128 位英文字母、数字、`-`、`_` 或非首位的点；不要使用自动触发保留的 `trigger-` 加 64 位小写十六进制数。命令行省略 `--id` 时自动生成。记录保留期间，服务按实际收到的请求判断：同号同内容返回原批次，同号异内容报 409。

**提交中断先查原号**，沿用原服务和原绑定。404 表示该服务当前没有记录，连接或授权失败表示查询未成功；两者都不能证明上游未受理。先核实原单，再为改过输入或发布目标的请求另取新号。

以下命令接在 `global-jr batch` 后，沿用原连接和权限。`list 0 20` 从第 0 项起列出最多 20 批（`limit` 为 1 至 100），`status trial` 立即查回执。`wait trial` 在批次状态不再是 `queued` 或 `running` 时返回。

**结束等待不等于全部结算**。逐项检查 `items`：只有 `done`、`failed`、`cancelled` 是终态。错误摘要用于定位，不是插件抛出的原始异常。客户端的 `batch wait` 只查回执，不是[动作申请额度](plugins.md#占用失败与接续)。

| 项的 `status` | 怎样处理 |
| --- | --- |
| `queued`、`running` | 看插件报告的 `progress` 和 `reasons`。额度限制看 `scope`（`shared` 或 `batch`）；`paused: true` 时请管理员[查暂停的池](#管理服务)。依赖停发时 `reasons` 可为空，另[查 `faults`](#管理员恢复) |
| `paused` | 用 `resume trial second` 解除对该项的暂停。整批暂停用 `resume trial` |
| `unconfirmed` | 保留原提交号，核对绑定和[接续依据](#保存和恢复)。拒绝 `rerun` 和整批清理 |
| `done` | 读取 `result`，需要文件时[按摘要取件](#传入文件与取件) |
| `failed`、`cancelled` | 已失败或已取消。重跑前先确认允许再次外发 |

### 前置项尚未结束或已失败

有[同批前置关系](request-syntax.md#同批前置关系)时，按原请求找到等待方列出的前置项，再按 `items[].id` 查各项状态：

- **仍在等**：前置项暂停、重试中、等待取消确认或 `unconfirmed` 时，等它结束的项仍可能显示 `queued`。即使 `wait` 已因批次暂停或受理不明而返回，也要先处理前置项，再查原号。
- **已被阻断**：等待方未执行，状态为 `failed`，`error` 指出直接阻断它的前置项。沿该项继续查找失败或取消的原因。被阻断的项已经结算，满足其他项对它的 `observes` 条件。

### 暂停、停止和重跑

以下命令接在 `global-jr batch` 后，沿用原连接和权限。省略项名时作用于整批：

- `pause trial second` 阻止新派发和新增占用，不中止运行中的动作。共享调用只有在所有当前等待者都暂停时才受阻。恢复整批不会解除逐项暂停，也不会恢复管理员暂停的池。
- `stop trial second` 请求停止一项。等确认取消后，观察该项结束的任务仍可继续。整批 `stop` 会阻止所有尚未启动的项，包括清理项。
- `rerun trial second` 为已结算且没有前置的项创建新批次和根调用。原绑定须可用且授权仍有效，子调用仍可按键复用。动态接入的动作换版或退出后，旧回执仍可查，重跑不能恢复已撤销的权限。

以[计数计划](#一次提交有前置关系的任务)为例，先取得重跑授权，确认所选项都已结算。重跑成功后按返回的新号查结果，原回执不变。

| 重跑范围 | 命令（接在 `global-jr batch` 后） | 结果 |
| --- | --- | --- |
| 整批 | `rerun --config .local/service.yaml plan-1` | 新批次保留原关系 |
| 有前置的单项 | `rerun --config .local/service.yaml plan-1 cleanup` | 拒绝并列出前置项，即使它们都已成功 |
| 无前置的单项 | `rerun --config .local/service.yaml plan-1 prepare` | 新批次只含 `prepare`，不带原关系 |

## 传入文件与取件

Node 客户端对普通请求只检查外层，直接提交给服务按实际绑定展开和预检。指定 `--inputs` 或请求中出现 `$file`、`$library`、`$eagle` 键时，客户端先查询服务槽位。查询不授予读取权限：只有展开后落在调用槽内的本地输入才需要授权，普通数据里的同名字段仍是数据。

**授权本机附件**：以下沿用[托管附件](request-syntax.md#托管附件)中的 `jobs/request.yaml`，假设 `service.yaml` 指向已开放 `show` 和槽位 `/src` 的受信服务。

1. 核对服务、用途和整批展开后每个 `$file` 的来源。本例读取 `jobs/media/a.png`。基准目录不限制访问，尤其要核对绝对路径、`..` 和标准输入的实际内容。
2. 保存本次唯一提交号，获准后执行 `global-jr batch submit --config service.yaml --id upload-1 --inputs jobs/request.yaml`。客户端先核对整批授权和输入，计算摘要，把附件替换为 `{sha256, size}`。请求文档和替换后的 JSON 各限 1 MiB，单独传输的附件可以更大。
3. 客户端按摘要补齐缺件后才提交请求。补件成功还要[核对批次回执](#根据回执继续)。排队和执行使用服务保存的内容；客户端为 stdin 暂存的文件在补件结束、失败或取消后清理。

**源码客户端**：用 `client.submit(id, request, inputBase, { stdin })` 传入调用方的 `stdin` 对象（如 `{ open: () => process.stdin }`）。读请求与补件须共用同一个对象。省略时不会自行读取宿主的标准输入。

**多个任务使用同一份内容**：确认目标服务已保存该文件、动作接受文件引用后，把已有的 `{sha256, size}` 放在请求的 `defs.source`，各任务在对应输入处写 `{$ref: "#/defs/source"}`。这样只[传递引用值](request-syntax.md#引用与合并)，不读本地文件，也不补件。若 `defs.source` 存的是 `$file`，仍需授权读取本地文件。同批中指向同一路径的 `$file` 可复用摘要，不同路径的相同内容也只补一次。

`$library`、`$eagle` 另需[源码客户端](../src/client.ts)的解析器。受信程序用 `client.submit(id, request, inputBase, { library, eagle })` 提供所需回调。回调接收 ID，核准后返回文件路径或其 Promise。省略 `inputBase` 时不读本地输入。此签名只适用于源码客户端；随版 `request` 动作和 [Node 包的 `submit`](../packages/runtime/README.md#中断与关闭) 都不提供本地补传。

`--inputs` 的授权止于所选服务。向图床发布和向生成站点提交须分别授权，见 [Generate 上传授权](../examples/generate/README.md#配置受信实例)。

若结果包含文件摘要，沿用提交目标，例如用 `global-jr service fetch --config service.yaml <SHA-256> <新文件路径>` 下载并校验，目标已存在时拒绝覆盖。

## 管理服务

用 `global-jr service health --connect-only` 检查连接和 `admin` 权限。以下命令接在 `global-jr` 后，需要管理权；请沿用目标服务的[连接选项](#准备与连接)，例如 `global-jr service manage --config service.yaml inspect`。表中的单引号示例用于 POSIX Shell；PowerShell 请用[文件或标准输入](instances.md#管理输入和受限上报)传入 JSON 或 YAML 对象。

| 命令 | 效果 |
| --- | --- |
| `service manage inspect` | 查动作绑定 `plugins`、接入修订 `attachments`、动态订阅名 `subscriptions`、额度、占用、派发状态、[触发进度](#自动触发) `triggers` 和[依赖故障](#按依赖停发与恢复) `faults` |
| `service manage reorder --file order.yaml` | 按 `inspect.orderRevision` [跨批调整派发顺序](#跨批调整派发顺序)，保存成功后返回新的管理视图 |
| `service manage preview-attach --file target.yaml` | 只连接已启动实例。[核准修订后接入](attachments.md#选择实现与换版)用 `attach`，移除用 `detach` |
| `service manage subscribe --file signal.yaml` | 为已启用的动作[注册持久订阅](attachments.md#订阅和上报)。取消用 `unsubscribe`；上报用 `event` 或 `observe`，可另授权[受限身份](instances.md#管理输入和受限上报) |
| `service manage restore-fault` | 按[管理员恢复](#管理员恢复)传入已停发的依赖名 |
| `service manage set-limit '{"name":"cpu","value":1}'` | 修改已有共享池的非负安全整数上限。`limit` 是 `value` 的兼容写法，不可同时填。加 `"dryRun":true` 只看拟议值和现状，不模拟派发 |
| `service manage pause-limit '{"name":"cpu"}'` | 临时拦住该池的新增需求，仍允许减少和归还。用 `service manage resume-limit '{"name":"cpu"}'` 恢复。扩容不会解除暂停 |
| `service manage cancel-usage '{"id":"render-17"}'` | 按[动态申请](plugins.md#排队与撤销)的编号撤销一次等待。返回 `{id, status}`，不停止动作，不强制归还 |
| `service manage register '{"name":"count","alias":"next"}'` | 用配置顶层 `catalog.next` 中的受信模块或[项目动作](#激活项目动作)切换新提交的绑定 |
| `service manage unload '{"name":"count"}'` | 停用新提交对该名字的绑定，保留旧调用需要的版本 |
| `batch cleanup trial` | 只清理整批已结算记录。仍被其他批次引用时拒绝，外置文件另管 |
| `service shutdown` | 停止触发并关闭服务，等待收尾和保存状态。不接受 `--start`，也不代表取消上游任务 |

### 跨批调整派发顺序

管理员用 `reorder` **替换整个服务的优先列表**。它决定就绪项竞争额度的先后，不能保证整批依次完成。需要等 B 结算才继续派发 A 时，先[暂停 A](#暂停停止和重跑)，核对未结项，待 B 结算后再恢复 A。已获配的工作继续执行。

1. 沿用原连接执行 `global-jr service manage --config .local/service.yaml inspect`，查 `orderRevision` 和 `order`。同时查各批回执，保留仍需优先的其他批次项。
2. 按 `batchId` 和顶层项 `id` 列出希望优先的项。可选尚在等[前置](#前置项尚未结束或已失败)或初次派发的项，以及调度票为 `running` 但[动态申请](#查额度和等待)仍是 `pending` 或 `paused` 的项。共享调用只选原持票位置，组合内部子批和外部额度申请不在此列。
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

### 查额度和等待

1. **查池**。沿用[本机示例](#本机示例)时执行 `global-jr service manage --config .local/service.yaml inspect`，对照 `limits`（容量）、`usage`（实际占用）和 `pausedLimits`（暂停分配的共享池）。只因余量不足可等归还。临时停发用 `pause-limit`，不是降到零。
2. **查调用**。`inspect` 的 `items` 列调度记录，不是批次回执。按 `batchId`、`id`、`action` 和 `path` 核对，组合内部可能有独立子批。`request` 只展示最近登记的动态申请。`uses` 是换算后的目标，不是当前持有量；`deadline` 若存在是绝对截止时间（Unix 毫秒），暂停期间仍计时。初次派发和 `ctx.wait()` 不产生申请号。
3. **只退出等待**。对 `pending` 或 `paused` 的申请，把 `request.requestId` 作为 `cancel-usage` 的 `id`，不要填批次号或项名。返回 `cancelled` 表示已撤销，`granted` 表示已获配，`exceeded` 表示已超限，`missing` 表示查不到此申请。再按原提交号查业务结果。

若有 `request.reason`，先区分暂停（`paused`）、需外部释放或恢复（`external`）、资源互等（`deadlock`）和受牵连（`blocked`）。这是对已声明资源关系的诊断，不代表业务已失败或资源已释放。

**降额不是暂停**。零容量拒绝任何新增正需求。已获配的占用和运行身份不变，即使占用高于新上限也能减少或归还。降额后超限的初次等待和动态申请即使已暂停也以超限结束，扩容不会复活；动态申请失败保留原票的占用。[旧快照中的待发项](#升级和回退)有兼容例外。

### 在外部进程执行，只申请共享额度

业务必须在本机程序内执行，又要和托管动作共用额度时，由受信管理程序调用 `global-jr service manage` 的 `lease` 操作或 `POST /manage/lease`。服务只管理额度，业务输入、执行和结果由调用方负责。托管动作由服务调度，无需另申请。

以下沿用[本机示例](#本机示例)的 `cpu` 池和[管理权限](#管理服务)。申请前保存实例、唯一申请号 `id` 和占用者标识 `owner`。两项标识各为 1–128 个英文字母、数字、下划线、短横线或非首位的点。固定编号只用于一次隔离试跑。

1. **申请**：将下列对象保存为 `lease.json`。`uses` 至少列一个已有共享池，用量为正安全整数。

   ```json
   {"op":"acquire","id":"encode-001","owner":"video","uses":{"cpu":1}}
   ```

2. **核对**：执行 `global-jr service manage --config .local/service.yaml lease --file lease.json`。核对回包的 `id`、`owner` 和 `status`。后续操作用同一命令换文件，正文只传 `op`、`id`、`owner`，例如 `{"op":"query","id":"encode-001","owner":"video"}`。
3. **按状态处理**：只有 `granted` 才可开工。业务结束（含失败）后，确认执行方及其子进程实际用完资源，再用 `{"op":"release","id":"encode-001","owner":"video"}` 归还。

| `status` | 下一步 |
| --- | --- |
| `queued` | 用 `query` 查原号，放弃等待用 `cancel`。对排队项执行 `release` 仍返回 `queued` |
| `granted` | 已获配。`cancel` 返回此值说明撤销未生效；若决定不用，确认尚未使用后归还。重复查到获配不重复执行业务 |
| `cancelled`、`released` | 分别确认已撤销等待、已归还。重复归还仍返回 `released` |
| `exceeded` | 需求超限。首次申请即超限不登记；排队后因降额超限则保留终态 |
| `missing` | 原号无记录，核对实例和标识，不能据此认定已获配或已归还 |

已登记的申请同号同内容返回原状态，换占用者或更改需求报 409。断线或进程退出不会自动归还；排队和未归还的占用都阻止[空闲退出](instances.md#显式开启空闲退出)。申请随实例状态保存，重启后核实新进程身份再查原号。管理员确认执行方及其子进程都已释放资源后可代为归还。

## 激活项目动作

从空实例开始时，优先由管理员[预览并接入项目](attachments.md)。下例适用于部署方在服务配置中逐个指定动作。

**项目声明依赖，服务选择开放哪些动作**。例如[排序示例](../examples/README.md#两个项目共用一次提交)的[使用方](../examples/service/jr.yaml)给排序项目取名 `rank`。[服务配置](../examples/service/service.yaml)把它的公开动作绑定为 `$choose`：

```yaml
init:
  plugins:
    choose: {project: ./jr.yaml, alias: rank, action: choose}
```

`project` 相对服务配置指向**使用方清单**，`alias` 是其中的依赖别名，`action` 是提供方的公开动作名。组合请求里的依赖由声明组合的项目解析，不自动对客户端开放。客户端从请求中选择的槽位动作和回调须另行启用，如示例中的 `candidates`、`stable` 和 `fast`。

| 动作来源 | 如何选定实现 |
| --- | --- |
| [源码目录](projects.md#本地项目) | 使用方引用提供方清单。联调可以同版重载，无需发布 |
| [已安装的直接包](projects.md#包依赖与默认动作) | 使用方声明 `{package: 包名}`，按 pnpm 实际安装结果加载。服务绑定不填 `version` |
| [JR 发行项目](installation.md#安装与选版) | 冷启动默认按使用方 `jr.lock` 选版。运行中用 `catalog` 注册时写明已安装的精确 `version` |
| [直接模块](#本机示例) | 不经过项目别名。用 `catalog` 注册时须给模块指定 `version`，修改入口或绑定描述要换版本 |

托管源码或直接包时，使用项目内的 JS/TS 模块或 YAML 组合。导入路径用字面量，运行时读取的交付文件列入 [`resources` 路径数组](distribution.md#随项目交付资源)，例如[采集程序](../examples/service/rank/jr.yaml)。映射或生成的资源先在作者端打包。激活时固定所选实现、组合请求、依赖和声明资源，不冻结外部实时业务数据。动作的 `uses` 还须对应服务共享额度。

使用可选项目 Generate 时，先按其[托管说明](../plugins/generate/README.md#托管生成)配置渠道和存储。将 `generate` 绑定为 `shot` 后，离线渠道的示例为 `run: {$shot: {profile: demo, model: echo, prompt: hello}}`，成功后从该项的 `result.files` 取摘要。

### 切换新提交的绑定

更新源码、包或锁不会自动切换 `init.plugins` 和 `catalog` 指定的动作。管理员用 `register` 切换；[动态接入的项目](attachments.md#选择实现与换版)用 `attach`，自动重载还需显式授权 `dev: true`。

切换只影响新工作。原批次和已登记待办各自保留当时的绑定及可见范围，包括调用时才在回调实参中出现的动作。共享调用接续时沿用发起方的绑定与额度策略，不借用其他等待者的权限。

**试跑同版重载**：按[排序示例](../examples/README.md#两个项目共用一次提交)从完整发行版复制两个目录。进入新副本的 `examples/service/`，选空闲回环端口。启动前保留 `service.yaml` 的全部 `init.plugins`，另加顶层候选：

```yaml
catalog:
  next: {project: ./jr.yaml, alias: rank, action: choose}
```

运行 `global-jr serve service.yaml`，确认 `started: true`。另一终端在同目录执行 `global-jr run request.yaml`，核对 `sample-1` 的结果为 `A`。保留原件，在副本的 `rank/actions.mjs` 中将 `choose` 的返回语句改为 `return "test";`。管理员执行：

```sh
global-jr service manage --config service.yaml register '{"name":"choose","alias":"next"}'
global-jr service manage --config service.yaml inspect
```

这里的 `alias: next` 指 `catalog.next`，不是项目别名。候选加载失败时保留原绑定；成功后查 `plugins` 中 `choose` 的 `active` 和 `available`。同一模块的其他动作不变。

将 `request.yaml` 另存为 `next.yaml`，只把 `id` 改成 `sample-2`。运行 `global-jr run next.yaml`，首项 `result.items[0].result` 应为 `test`。用 `global-jr batch status --config service.yaml sample-1` 查原号，`items[0].result` 仍为 `A`。最后用 `global-jr service shutdown --config service.yaml` 关闭自己启动的示例服务。

## 自动触发

规则决定何时产生**新请求**。自动请求和手动提交共用预检、调度额度、批次控制和回执。按规则来源选择授权方式：

- 已有空实例：管理员[接入项目入口](attachments.md#试跑余额提醒)，一并启用该入口选定的动作和规则。
- 动作已启用：管理员[注册持久订阅](attachments.md#订阅和上报)，独立增删规则。
- 部署方用服务配置管理规则：在顶层 `triggers` 点名授权，按下例启动。观测、余量和事件规则还须单列 `source`，时间规则不填。

### 试跑一次余额提醒

在[本机示例](#本机示例)的工作目录新建 `monitor/jr.yaml`。规则 `low` 监测对象 `account`，触发时调用服务的 `$count`：

```yaml
exports:
  triggers:
    low:
      objects: [account]
      when: {source: balance, below: 20, reset: 30}
      request:
        run: {$count: $trigger.object}
```

把计数服务配置另存为 `.local/monitor.yaml`，改用空闲端口和新状态文件（例如 `state: monitor.json`）。保留 `init`，在顶层增加以下授权。`project` 相对服务配置直接指向**定义规则的清单**，`actions` 只列允许该规则使用的服务端动作名，包括请求中的嵌套动作和回调：

```yaml
triggers:
  warn:
    project: ../monitor/jr.yaml
    rule: low
    source: balance
    actions: [count]
```

运行 `global-jr serve .local/monitor.yaml`，确认 `started: true` 后，在另一终端以管理员权限报告一次余额：

```sh
echo '{"source":"balance","object":"account","sequence":1,"value":19}' | global-jr service manage --config .local/monitor.yaml observe --file -
global-jr service manage --config .local/monitor.yaml inspect
```

在 `triggers` 中找到 `name: warn`、`object: account`，把 `lastId` 的值代入 `global-jr batch wait --config .local/monitor.yaml <提交号>`。首项应为 `done`，结果为 `7`（`account` 的长度）。重复报告同一序号不会产生新批次。试完用 `global-jr service shutdown --config .local/monitor.yaml` 关闭自己的实例。

### 选择触发条件

每条规则指定非空且不重复的 `objects`、一个 `when` 和一个普通请求对象 `request`。时间用 Unix 毫秒，间隔用毫秒。下表给出可选条件，使用时一并匹配授权和业务动作：

| `when` | 配置式授权的 `source` 与触发行为 |
| --- | --- |
| `{at: 1800000000000}` | 不写 `source`。指定时刻执行一次；加 `every: 300000` 从该时刻起每五分钟一次 |
| `{at: 1800000000000, policy: true}` | 不写 `source`。单项请求返回含 `nextAt` 的对象。填晚于本轮的绝对时刻，或用 `{nextAt: null}` 停检该对象。结算后缺少有效值则停检并记录错误 |
| `{source: balance, below: 20, reset: 30}` | `source: balance`。业务方通过 `observe` 报告余额。低于 20 触发一次，达到 30 后才再次允许触发 |
| `{available: cpu, below: 1, reset: 1}` | `source: cpu`。服务监测共享上限扣除在途占用后的余量，不是累计余额。提醒动作不能占用被监测额度，不能直接沿用上例占用 `cpu` 的 `count` |
| `{event: changed, debounce: 10000}` | `source: changed`。用 `event` 代替 `observe`，省略 `value`。每个对象最后一次事件后静默十秒再提交；省略 `debounce` 则立即触发 |

- **传值**：在规则请求中用整值 `$trigger.object`、`$trigger.round`、`$trigger.at` 取得对象、轮次和触发时刻。阈值规则另有 `$trigger.value`。手动请求不会替换这些字符串。
- **上报**：`observe` 和 `event` 的 `sequence` 是非负安全整数，按上报类型、来源和对象递增。旧序号、重复序号和 `dryRun: true` 不产生新提交。阈值须满足 `reset >= below`。
- **合并巡检**：同一时间规则的同一对象错过多轮或上一轮尚未结算时，只保留最新待办，适合刷新现状，不适合逐期结算。需要每轮重新采样时还要设计[动作查重键](plugins.md#嵌套调用与复用)。

### 控制规则和批次

管理员用 `service manage inspect` 按服务侧规则名和对象查看 `enabled`、`paused` 和下一计划时刻 `next`。`lastId` 指最近已提交的批次；出现 `pending` 或 `error` 时，先核对待办和原绑定，不要把上次结果当成本轮结果。

控制命令用服务侧名称，例如 `global-jr service manage --config .local/monitor.yaml pause-trigger '{"name":"warn"}'`，作用于该规则的全部对象。

- `pause-trigger` 阻止新提交，但仍接收观测和事件。`resume-trigger` 恢复后可补到期巡检，不重放暂停期间的即时提醒。
- `disable-trigger` 停用规则，不再接收该规则的观测和事件。重新启用仍在授权范围内的规则用 `enable-trigger`，而非 `resume-trigger`。
- 已提交的工作[按提交号单独控制](#根据回执继续)。`batch pause` 不暂停整条规则。退出客户端不影响服务；关闭服务停止该进程的全部触发，重启按[快照](#保存和恢复)接续。

## 按依赖停发与恢复

服务按依赖名跨批统计[插件报告的故障](plugins.md#插件如何报告故障)。同一依赖默认连续收到 3 次 `unknown` 后停发。并发时已有请求可能在途，阈值只限制后续外发。新建状态时可用 `init.consecutive` 为所有依赖设置阈值（至少为 2 的安全整数）；`false` 只关闭连续计数，明确故障仍立即停发。

| `service manage inspect` 中的 `faults[].reason` | 停发条件 |
| --- | --- |
| `unknown` | 按插件报告顺序连续达到阈值；停发前报告 `null` 打断计数 |
| `site-offline`、`upload-offline` | 确认站点或图床停服，立即停对应站点或图床 |
| `account-unpaid`、`credential-invalid` | 确认欠费或凭据失效，立即停对应账号 |

`unknown` 是依赖的故障分类，`unconfirmed` 是单项结果未确认。例如 [Generate 的提交分类](../examples/generate/references/protocol.md#给提交错误分类)可以把一次明确拒单的 5xx 计为 `unknown`，同时把该项结算为 `failed`。

停发只拦截需要该依赖的新外发。在途任务按原身份续查、取件；受理不明时保留适用占用，先对账。停发不改变共享上限，迟到的成功回包、`resume` 和 `set-limit` 都不能解除停发。

### 管理员恢复

以下命令沿用[共享环境](#准备与连接)的 `JR_ADMIN`。使用未设 `auth` 的本机示例时去掉 `--token-env JR_ADMIN`。示例中的 `count` 不报告故障，`site-a` 代表实际报告的依赖。

1. 运行 `global-jr service manage --connect 127.0.0.1:7310 --token-env JR_ADMIN inspect`。查看 `faults` 数组，例如 `[{"name":"site-a","reason":"unknown","count":3,"stopped":true}]`。只有 `stopped: true` 才能恢复；仍在计数或没有记录时，恢复请求返回 409。
2. 核实故障已排除、允许等待项继续外发后，按返回的 `name` 执行 `global-jr service manage --connect 127.0.0.1:7310 --token-env JR_ADMIN restore-fault '{"name":"site-a"}'`。服务确认清零状态已保存后才放行。
3. 核对返回的 `faults` 中该条记录已移除，再按原提交号查 `status`。等待项仍须满足其他依赖、暂停和额度条件；失败项和受理不明项不会因此重发。

## 保存和恢复

服务先占用监听端口，再独占 `state` 文件。配置、状态和日志分开保存，路径相对配置文件。首次启动按 `init` 初始化。重启按完整检查点和连续增量恢复额度、绑定、批次、调用进度、结果及故障状态；修改 `init` 不会覆盖已有状态。

将状态放在支持同目录硬链接和原子改名的本地文件系统上。首次保存用硬链接独占发布，遇到同名文件会停止，避免覆盖其他写入方的内容。

**状态主文件与增量目录成组保存、成组恢复**。例如 `state: jobs.json` 对应 `jobs.json` 和 `jobs.json.journal/`。主文件为 `format: 2` 时只是检查点，必须有配套的增量文件，即使还没有新增记录。服务只恢复已提交的连续部分，不采纳未提交尾部。定期合并检查点，正常关闭时写回完整快照（`format: 1`）。不要改名、拼接增量文件或用诊断日志补单。

**升级或迁移前**，先关闭原写入方，再一起备份配置、认证文件、状态主文件及其增量目录（如有）、状态文件同级的 `blobs/` 和下表所列原件，包括旧任务仍引用的修订。保持原有访问限制。两种绑定可以并存：

| 绑定来源 | 恢复所需原件 |
| --- | --- |
| [动态接入](attachments.md#选择实现与换版) `attach` | 保存 `<状态文件>.grants/` 全目录。例如 `jobs.json.grants/` 保存受信授权，`jobs.json.grants/objects/` 按摘要保存各动作的执行描述、实现、声明资源和依赖。服务校验后重建运行副本。授权或归档缺件时补回原件，不能用当前安装目录代替 |
| [配置绑定](#激活项目动作) `init.plugins`、`catalog` | 保留原绑定描述和模块。通过项目绑定时还要保留使用方清单、锁和所需制品，能在原路径还原组合请求、声明资源和依赖。运行副本不随快照保存 |

### 升级和回退

- **旧快照无改序记录**：从默认顺序、修订 0 开始。回退到不支持[跨批改序](#跨批调整派发顺序)的版本前，核对仍在等待的项。
- **旧零容量等待**：旧调度快照没有 `admissionVersion` 时，已在调度器登记、尚未获配的初次任务（含暂停项）沿用原身份等扩容，再次保存仍保留兼容标记。沿用原号核对并用 `set-limit` 恢复所需容量；若另有暂停，还须分别解除。新申请不继承此例外，不能靠重新提交续等。
- **旧绑定和规则**：新版能读入逐批内联的绑定和逐对象内联的退役规则，核对修订与授权后，下一次保存改用共享记录。
- **回退**：`format: 1` 不保证旧程序能读新快照。先停写并核对备份后受理和完成的工作，再恢复与旧版配套的整组备份，不混用不同时间的主文件和增量目录。

### 中断后核对

1. **先保留现场，再用原配置启动**。缺主文件但仍有增量、缺少配套增量、提交位置冲突、序号断裂、摘要错误或缺少 `faults` 快照都会阻止恢复。写入失败也会中止派发。先排查存储与独占写入方，核对写入版本和最后一组完整备份；勿删状态重开。保存失败不能证明上游未受理。
2. **查绑定**。用 `service manage inspect` 查 `plugins`。`active` 表示新提交选用的绑定，`available` 表示已加载。未结算项所需的原件缺失或摘要不符时，补齐原件后再重启；同名同版不能代替原实现。其他可用绑定仍可工作。
3. **查原批次**。服务依据保存的计划和结算结果继续派发就绪项。按原号[核对等待或阻断原因](#前置项尚未结束或已失败)，无需重新提交。
   - 已结算项直接查回执，不必重载旧实现。
   - 中断的外部工作凭 `resume(progress, ctx)` 接续。缺少依据时按 `unconfirmed` 核对原单并保留占用。公开进度可合并更新，不能替代插件保存的接续信息。
   - 动态等待按[原申请号和目标](plugins.md#排队与撤销)接回，停机不重置截止时间；已到期的等待按撤销处理。
4. **查触发进度**。服务保存批次和触发进度后才派发，重启按规则修订和对象接续。清理批次不重置上报序号。配置规则首次启动即启用；恢复没有触发记录的旧快照时先保持停用，管理员核对后用 `enable-trigger` 启用。同一修订保留暂停或停用状态；改变规则或动作授权会产生新修订。

生成动作的 `sending` 仅表明已保存外发意图。保留原提交号，按[Generate 托管回执](../plugins/generate/README.md#托管回执与接续)或[回环示例的接续约定](../examples/generate/README.md#按阶段接续)对账，禁止据此重发。
