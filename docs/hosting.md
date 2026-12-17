# 托管一批请求

`global-jr batch submit` 把请求交给常驻服务。服务保存整批后返回回执，客户端即可退出。已有提交号时，用原入口[查回执](#根据回执继续)或[取件](#传入文件与取件)。维护服务见[管理命令](#管理服务)和[重启恢复](#保存和恢复)。

## 准备与连接

已有服务时，按下表连接。自行试跑可直接看[本机示例](#本机示例)。

| 连接方式 | 行为 |
| --- | --- |
| `--connect 地址` | 只连接。省略连接选项时用 `127.0.0.1:7310` |
| `--config .local/service.yaml` | 从受信服务配置读取 `listen`，与 `--connect` 二选一 |
| `--config .local/service.yaml --start` | 优先复用已有服务，仅在确认拒绝连接时按配置启动 |

请求顶层的 `scheduler` 只供 `batch submit` 选连接，与[本批额度和优先级 `schedule`](request-syntax.md#调度) 分开。如需在请求中指定连接，以下两种写法选其一：

- `scheduler.config` 相对请求文件解析，须显式传入指向同一文件的 `--config`。
- `scheduler.connect` 指定地址，与 `--config` 互斥。显式 `--connect` 须与它同源；携带 `--inputs` 或 `--token-env` 时必须显式指定。

共享环境可在服务配置顶层加 `auth: {tokenEnv: JR_USER, adminTokenEnv: JR_ADMIN}`，服务进程从环境取得不同的值。客户端用 `--token-env JR_USER` 或 `--token-env JR_ADMIN` 选择权限。每个服务只承载同一数据授权范围，普通用户也能查询和控制该服务的其他批次。跨机器连接由部署方提供受信 HTTPS 入口，客户端必须指定 `--token-env`。

## 本机示例

按[源码入口](development.md#从本仓运行)准备环境，两个终端都从仓库根运行。在空目录 `.local/` 中新建 `service.yaml`，选用空闲回环端口。此例仅适用于受信的单用户环境：未设 `auth` 时，能直接连接本机端口的进程拥有管理权。

```yaml
listen: '127.0.0.1:7310'
state: jobs.json
log: access.log
init:
  limits: {cpu: 2}
  plugins:
    count: {module: ../examples/plugins/count.mjs, version: '1', uses: {cpu: 1}}
```

先在一个终端前台运行 `node src/cli.ts serve .local/service.yaml`。`started: false` 表示端口已有服务，请换用空闲端口并同步修改下列地址。确认 `started: true` 后，在另一个终端运行：

```powershell
node src/cli.ts batch submit --connect 127.0.0.1:7310 --id trial examples/batch.yaml
node src/cli.ts batch wait --connect 127.0.0.1:7310 trial
node src/cli.ts batch status --connect 127.0.0.1:7310 trial
```

`submit` 返回批次 `id: "trial"` 表示服务已接管，成功与否看每项结果。核对 `wait` 返回的 `items`：`first` 和 `second` 都应为 `done`，`result` 分别是 5 和 6。确认是自己启动的示例后，用 `node src/cli.ts service shutdown --connect 127.0.0.1:7310` 关闭。

## 根据回执继续

`submit` 接受[请求文件或实例名加字符串](request-syntax.md#单次调用)。与本地 `run` 不同，`submit` 在实例名后仍解析选项。要给 `count` 传字面量 `--help`，用 `global-jr batch submit --id trial-text count '--' --help`。

建议用 `--id` 预先指定唯一提交号，省略时自动生成。记录保留期间，服务按实际收到的请求判断：同号同内容返回原批次，同号异内容报 409。

**提交中断先查原号**，沿用原服务和原绑定。404 表示该服务当前没有记录，连接或授权失败表示查询未成功；两者都不能证明上游未受理。先核实原单，再为改过输入或发布目标的请求另取新号。

以下命令接在 `global-jr batch` 后，沿用原连接和权限。`list 0 20` 从第 0 项起列出最多 20 批（`limit` 为 1 至 100），`status trial` 立即查回执。`wait trial` 在批次状态不再是 `queued` 或 `running` 时返回；即使命令成功，也要逐项看 `items`。

| 项的 `status` | 怎样处理 |
| --- | --- |
| `queued`、`running` | 看 `reasons` 中的额度限制和插件报告的 `progress`。依赖停发时也可能处于这两种状态，`reasons` 可为空；请管理员[查 `faults`](#管理员恢复) |
| `paused` | 用 `resume trial second` 解除对该项的暂停。整批暂停用 `resume trial` |
| `unconfirmed` | 保留原提交号，核对绑定和[接续依据](#保存和恢复)。拒绝 `rerun` 和整批清理 |
| `done` | 读取 `result`，需要文件时[按摘要取件](#传入文件与取件) |
| `failed`、`cancelled` | 已失败或已取消。重跑前先确认允许再次外发 |

`pause trial second` 阻止新派发和新增占用；共享调用只有在所有当前等待者都暂停时才受阻。`stop trial second` 请求停止，等收尾后再查结算。`rerun trial second` 对已结算项按原绑定创建**新批次和根调用**。这些控制命令省略项名时作用于整批。

## 传入文件与取件

核对服务、路径和用途后，用 `global-jr batch submit --inputs` 授权客户端向该服务补传文件。客户端只在服务声明的槽位中解析 `$file`，相对路径以请求文件所在目录为准。先按摘要补齐缺件，再把文件引用替换为 `{sha256, size}` 提交。补件成功后仍须查收批次回执。

托管请求用 `$library` 或 `$eagle` 读取本地素材时，需由受信程序通过 `client.submit(id, request, inputBase, {library, eagle})` 提供对应的解析器。回调接收 ID，核对授权后返回文件路径或其 Promise。省略 `inputBase` 时不读取本地输入。

`--inputs` 的授权止于所选服务。向图床发布和向生成站点提交须分别授权，见 [Generate 上传授权](../examples/generate/README.md#配置受信实例)。

若结果包含文件摘要，用 `global-jr service fetch <SHA-256> <新文件路径>` 下载并校验，目标已存在时拒绝覆盖。可用[输入传输工作流](../workflows/inputs.ts)核对客户端补件。

## 管理服务

用 `global-jr service health` 检查连接。以下命令接在 `global-jr` 后，需要管理权。共享上限可以在业务满额时调整。

| 命令 | 效果 |
| --- | --- |
| `service manage inspect` | 查看实例版本、可用性、共享上限、实际占用、派发状态和[依赖故障](#按依赖停发与恢复) `faults` |
| `service manage restore-fault` | 按[管理员恢复](#管理员恢复)传入已停发的依赖名 |
| `service manage set-limit '{"name":"cpu","value":1}'` | 修改已有额度的上限，保留当前占用。加 `"dryRun":true` 只看拟议值和现状 |
| `service manage register '{"name":"count","alias":"next"}'` | 用配置顶层 `catalog.next` 中带显式版本的受信模块或[项目动作](#激活项目动作)切换新提交的绑定 |
| `service manage unload '{"name":"count"}'` | 停用新提交对该名字的绑定，保留旧调用需要的版本 |
| `batch cleanup trial` | 只清理整批已结算记录。仍被其他批次引用时拒绝，外置文件另管 |
| `service shutdown` | 关闭已运行的服务，不接受 `--start`，等待收尾并保存状态，不代表上游取消 |

## 激活项目动作

要把[已安装的发行项目](installation.md#安装与选版)中的公开动作绑定到服务，先在使用方安装，再由管理员激活。服务运行期间，`global-jr update --project .` 更新项目锁，`service manage register` 才切换新提交使用的版本。

`init.plugins` 负责初始化，`catalog` 提供运行中可切换的绑定。`project` 相对服务配置定位使用方的 `jr.yaml`，`alias` 是依赖别名，`action` 是项目公开的动作名。

下面是[两版 Generate 工作流](../workflows/project-host.ts)的服务配置片段。在仓库根目录用 `node workflows/project-host.ts` 复跑（需要 Bun）。工作流准备两版制品和两个回环站点，分别模拟旧单和新单。

```yaml
init:
  limits: {submit: 1}
  plugins:
    shot: {project: ./jr.yaml, alias: media, action: generate}
catalog:
  next: {project: ./jr.yaml, alias: media, action: generate, version: 2.0.0}
```

1. **准备使用方**：让 `plugins.media` 指向发行清单，在使用方目录用与服务相同的 `JR_HOME` 执行 `global-jr install --project .`。确认 `jr.lock` 锁定 `1.0.0`，备份这份锁并保留原制品。
2. **冷启动并提交**：`init.plugins.shot` 将 `media` 的公开动作 `generate` 绑定为服务实例 `shot`。客户端请求写 `run: {$shot: {prompt: synthetic}}`。
3. **准备第二版**：发行清单指向 `2.0.0` 后，在使用方目录执行 `global-jr update media --project .`。用 `service manage inspect` 核对 `shot` 的 `1.0.0` 仍为 `active: true`。
4. **切换新提交**：管理员沿用原连接执行 `service manage register '{"name":"shot","alias":"next"}'`。这里的 `next` 指服务的 `catalog.next`。再查 `service manage inspect`，确认 `shot` 的 `2.0.0` 同时为 `active: true` 和 `available: true`。

[重启恢复](#保存和恢复)按已保存的版本和摘要核对绑定。示例中，旧件缺失或同版换件时，旧版显示 `available: false`，中断的旧项为 `unconfirmed`，新版仍能接单。补齐原件再重启，工作流核对旧站 `job-1` 累计提交一次、查单两次、取件一次。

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

服务先占用监听端口，再独占 `state` 文件。配置、状态和可选日志分开保存，路径相对配置文件。**仅在状态文件不存在时按 `init` 初始化**。重启从快照恢复额度、绑定、批次、调用进度、结果及故障阈值、计数和停发状态；修改 `init.consecutive` 不会覆盖快照。

服务可合并公开进度更新。核对上游受理情况要看[插件保存的接续信息](plugins.md#占用失败与接续)，不能只凭调度占用判断。

1. 保留原入口模块、依赖和对应的 `init.plugins` 或 `catalog` 描述。项目动作还需保留使用方清单、各版制品及可还原它们的锁。迁移前先关闭原写入方，状态文件与同级 `blobs` 目录一起迁移。
2. 用原配置启动。状态损坏或缺少 `faults` 快照时启动失败；保留原件，核对写入版本及备份，勿删状态重开。快照写入失败也会中止派发，先排查存储再按最后成功保存的状态恢复。
3. 用 `service manage inspect` 查 `plugins`。服务按冻结版本核对入口与描述摘要；`available: false` 时先补齐原件再重启，其他可用版本可独立工作。
4. 查原批次。已完成项直接取结果；中断的调用由插件用 `resume(progress, ctx)` 接续。缺少接续依据或结果不明时，按 `unconfirmed` 核对原调用。Generate 见[按阶段接续](../examples/generate/README.md#按阶段接续)。

用 [`node workflows/service.ts`](../workflows/service.ts) 回环验证源码版 CLI，验证[独立文件](distribution.md#独立构建-just-run)时运行 `node workflows/service.ts dist/just-run.min.mjs`。分项查看[故障停发](../workflows/faults.ts)、[恢复](../workflows/recover.ts)和[宿主保存与版本切换](../workflows/host.ts)。
