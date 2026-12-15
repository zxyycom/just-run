# 托管一批请求

用 `submit` 把一项或一批请求交给同一个服务。服务保存整批后签发回执，客户端可以退出。重连时用**原入口和提交号**查询，每项分别结算。只想在当前进程执行，见[本地运行](../README.md)。何时需要服务接管，见[托管选型](records.md#托管选型)。

## 准备与连接

在 Just Run 根目录按[本地示例](../README.md#运行三镜头示例)准备 Node.js 和包依赖。在空的 `.local/` 下新建 `service.yaml`，选用空闲回环端口。此例仅适用于受信的单用户环境：未设 `auth` 时，能直接连接本机端口的进程拥有管理权。

```yaml
listen: '127.0.0.1:7310'
state: jobs.json
log: access.log
init:
  limits: {cpu: 2}
  plugins:
    count: {module: ../examples/plugins/count.mjs, version: '1', uses: {cpu: 1}}
```

先在一个终端前台运行 `node src/cli.ts serve .local/service.yaml`。确认输出 `started: true` 后，在另一个终端运行：

```powershell
node src/cli.ts submit --connect 127.0.0.1:7310 --id trial examples/batch.yaml
node src/cli.ts wait --connect 127.0.0.1:7310 trial
node src/cli.ts status --connect 127.0.0.1:7310 trial
```

`submit` 返回批次 `id: "trial"` 即表示已接管。核对 `wait` 返回的 `items`：`first` 和 `second` 都应为 `done`，`result` 分别是 5 和 6。确认是自己启动的示例后，用 `node src/cli.ts shutdown --connect 127.0.0.1:7310` 关闭。

| 连接方式 | 行为 |
| --- | --- |
| `--connect 地址` | 只连接。省略连接选项时用 `127.0.0.1:7310` |
| `--config .local/service.yaml` | 从受信服务配置读取 `listen`，与 `--connect` 二选一 |
| `--config .local/service.yaml --start` | 优先复用已有服务，仅在确认拒绝连接时允许按配置启动。连接失败时报告错误 |

请求顶层的 `scheduler` 只供 `submit` 选连接，与[本批额度和优先级 `schedule`](../README.md#在当前进程调度) 分开。如需在请求中指定连接，以下两种写法选其一：

- `scheduler.config` 相对请求文件解析，须显式传入指向同一文件的 `--config`。
- `scheduler.connect` 指定地址，与 `--config` 互斥。显式 `--connect` 须与它同源；携带 `--inputs` 或 `--token-env` 时必须显式指定。

共享环境可在服务配置顶层加 `auth: {tokenEnv: JR_USER, adminTokenEnv: JR_ADMIN}`，服务进程从环境取得不同的值。客户端用 `--token-env JR_USER` 或 `--token-env JR_ADMIN` 选择权限。每个服务只承载同一数据授权范围，普通用户也能查询和控制该服务的其他批次。跨机器连接由部署方提供受信 HTTPS 入口，客户端必须指定 `--token-env`。

## 根据回执继续

`submit` 接受[请求文件或实例名加字符串](../README.md#写请求)。建议事先指定唯一的 `--id`，省略时自动生成。记录保留期间，服务收到同号同内容返回原批次，同号异内容报 409。**提交中断先查原号**。404 表示该服务当前没有记录，连接或授权失败表示查询未成功。两者都无法证明上游未受理。

接续已提交的批次时，沿用原提交号和原绑定。若改了提示词、素材或发布目标，另建请求并使用新提交号。先核对原单是否已受理，避免把旧结果关联到新输入，或重复外发。

以下命令接在 `node src/cli.ts` 后，沿用原连接和权限。`list 0 20` 分页列批次，`status trial` 立即查回执。`wait trial` 等到整批没有 `queued` 或 `running` 项才返回；即使命令成功，也要逐项看 `items`。

| 项的 `status` | 怎样处理 |
| --- | --- |
| `queued`、`running` | 看 `reasons` 中的额度限制和插件报告的 `progress`。依赖停发时也可能处于这两种状态，`reasons` 可为空；另开终端请管理员[查 `faults`](#管理员恢复) |
| `paused` | 用 `resume trial second` 解除对该项的暂停。整批暂停用 `resume trial` |
| `unconfirmed` | 保留原提交号，核对绑定和[接续依据](#保存和恢复)。拒绝 `rerun` 和整批清理 |
| `done` | 读取 `result`，需要文件时[按摘要取件](#传入文件与取件) |
| `failed`、`cancelled` | 已失败或已取消。若确需重新执行，先确认允许再次外发 |

`pause trial second` 阻止新派发和新增占用；共享调用只有在所有当前等待者都暂停时才受阻。`stop trial second` 请求停止，等收尾后再查结算。`rerun trial second` 对已结算项按原绑定创建**新批次和根调用**。这些控制命令省略项名时作用于整批。

## 传入文件与取件

`submit --inputs` 允许客户端读取请求中声明的本地输入并向选定服务补传。先核对目标、路径和用途。客户端按服务声明的槽位解析 `$file`，相对路径以请求文件所在目录为准。客户端按摘要补齐缺件，再提交替换为 `{sha256, size}` 的请求；补件成功与整批接管是两步。

使用 `$library` 或 `$eagle` 时，由受信的调用程序通过 `client.submit(id, request, inputBase, {library, eagle})` 提供对应的解析器。回调接收 ID，核对授权后返回文件路径或其 Promise。省略 `inputBase` 时不读取本地输入。

`--inputs` 只授权把文件传给选定的托管服务。向图床上传或向生成站点提交须分别核对目标和用途；摘要相同只说明字节相同。更换目标时，重新确认发布权限并核验该目标上的文件，见 [Generate 上传授权](../examples/generate/README.md#配置受信实例)。

若结果包含文件摘要，用 `fetch <SHA-256> <新文件路径>` 下载并校验，目标已存在时拒绝覆盖。可用[输入传输工作流](../workflows/inputs.ts)核对客户端补件。

## 管理服务

以下命令接在 `node src/cli.ts` 后，需要管理权。共享上限可以在业务满额时调整。

| 命令 | 效果 |
| --- | --- |
| `manage inspect` | 查看实例版本、可用性、共享上限、实际占用、派发状态和[依赖故障](#按依赖停发与恢复) `faults` |
| `manage restore-fault` | 按[管理员恢复](#管理员恢复)传入已停发的依赖名 |
| `manage set-limit '{"name":"cpu","value":1}'` | 修改已有额度的上限，保留当前占用。加 `"dryRun":true` 只看拟议值和现状 |
| `manage register '{"name":"count","alias":"next"}'` | 用配置顶层 `catalog.next` 中已部署、带显式版本的受信模块描述切换新提交的绑定 |
| `manage unload '{"name":"count"}'` | 停用新提交对该名字的绑定，保留旧调用需要的版本 |
| `cleanup trial` | 只清理整批已结算记录。仍被其他批次引用时拒绝，外置文件另管 |
| `shutdown` | 关闭服务，等待收尾并保存状态，不代表上游取消 |

## 按依赖停发与恢复

同一宿主按依赖名跨批统计[插件报告的故障](../README.md#插件如何报告故障)，**默认连续 3 次 `unknown` 就停发该依赖**。首项试运行关闭：额度允许时后续项无需等首项成功，因此阈值并非最多发出的请求数。新建状态时可用 `init.consecutive` 为所有依赖设置阈值（至少为 2 的安全整数）；`false` 只关闭连续计数，明确故障仍立即停发。

| `manage inspect` 中的 `faults[].reason` | 停发条件 |
| --- | --- |
| `unknown` | 同一依赖按提交回包顺序累计到阈值，错误码和原文可以不同 |
| `site-offline`、`upload-offline` | 确认站点或图床停服，立即停对应站点或图床 |
| `account-unpaid`、`credential-invalid` | 确认欠费或凭据失效，立即停对应账号 |

**`unknown` 是依赖的故障分类，`unconfirmed` 表示某项的结果未确认**。例如 [Generate](../examples/generate/README.md#给提交错误分类) 收到明确拒单的 5xx，可能计一次故障，而该项已是 `failed`。停发前，同站提交成功、普通拒单或已识别的非系统错误打断该站计数；异站成功、查单和取件均不影响它。

停发只拦需要该依赖的新外发。在途任务按原身份续查、取件；受理不明的保留适用占用，先对账。停发不改共享上限；迟到的成功回包、批次 `resume` 和 `set-limit` 都不能解除停发。

[Generate](../plugins/generate/faults.ts) 在停发时结束本轮计数。旧请求的迟到回包仍用于核对原单；管理员恢复后，它们不会打断新一轮计数或再次触发停发。

### 管理员恢复

以下命令沿用[共享环境](#准备与连接)的 `JR_ADMIN`。使用未设 `auth` 的本机示例时去掉 `--token-env JR_ADMIN`。示例中的 `count` 不报告故障，`site-a` 代表实际报告的依赖。

1. 运行 `node src/cli.ts manage --connect 127.0.0.1:7310 --token-env JR_ADMIN inspect`。查看 `faults` 数组，例如 `[{"name":"site-a","reason":"unknown","count":3,"stopped":true}]`。只有 `stopped: true` 才能恢复；仍在计数或没有记录时，恢复请求返回 409。
2. 核实故障已排除、允许等待项继续外发后，按返回的 `name` 执行 `node src/cli.ts manage --connect 127.0.0.1:7310 --token-env JR_ADMIN restore-fault '{"name":"site-a"}'`。服务确认清零状态已保存后才放行。
3. 核对返回的 `faults` 中该条记录已移除，再按原提交号查 `status`。等待项仍须满足其他依赖、暂停和额度条件；失败项和受理不明项不会因此重发。

## 保存和恢复

服务先占用监听端口，再独占 `state` 文件。配置、状态和可选日志分开保存，路径相对配置文件。**仅在状态文件不存在时按 `init` 初始化**。重启从快照恢复额度、绑定、批次、调用进度、结果及故障阈值、计数和停发状态；修改 `init.consecutive` 不会覆盖快照。

托管服务可以合并公开进度更新。插件在外发前用 `await ctx.save(...)` 保存尝试身份和意图，取得上游任务号后再保存，接续时才能区分需要对账和可以直接续查的项。调度快照只说明占用，不能证明上游是否受理。

1. 保留原入口模块、依赖和对应的 `init.plugins` 或 `catalog` 描述。迁移前先关闭原写入方，状态文件与同级 `blobs` 目录一起迁移。
2. 用原配置启动。状态损坏或缺少 `faults` 快照时启动失败；保留原件，核对写入版本及备份，勿删状态重开。快照写入失败也会中止派发，先排查存储再按最后成功保存的状态恢复。
3. 用 `manage inspect` 查 `plugins`。服务按冻结版本核对入口与描述摘要；`available: false` 时先补齐原件再重启，其他可用版本可独立工作。
4. 查原批次。已完成项直接取结果；中断的调用由插件凭[已保存进度](../README.md#占用失败与接续)和 `resume(progress, ctx)` 接续。缺少接续依据或结果不明时，按 `unconfirmed` 核对原调用。Generate 见[按阶段接续](../examples/generate/README.md#按阶段接续)。

用 [`node workflows/service.ts`](../workflows/service.ts) 回环验证源码版 CLI，核对构建产物时追加 `dist/just-run.min.mjs`。分项查看[故障停发](../workflows/faults.ts)、[恢复](../workflows/recover.ts)和[宿主保存与版本切换](../workflows/host.ts)。
