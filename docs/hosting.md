# 托管一批请求

用 `submit` 把一项或一批请求交给同一个服务。服务保存整批后签发回执，客户端可以退出。重连时用**原入口和提交号**查询，每项分别结算。只想在当前进程执行，见[本地运行](../README.md)。何时需要服务接管，见[托管选型](records.md#托管选型)。

## 准备与连接

按[本地调度](../README.md#在当前进程调度)准备依赖。在 Just Run 根目录新建 `.local/service.yaml`，选用空闲回环端口。此例仅适用于受信的单用户环境：未设 `auth` 时，能直接连接本机端口的进程拥有管理权。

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

回执的 `id` 是 `trial`，`items` 中的 `first` 和 `second` 应分别得到 `result` 5 和 6。确认是自己启动的示例后，用 `node src/cli.ts shutdown --connect 127.0.0.1:7310` 关闭。

| 连接方式 | 行为 |
| --- | --- |
| `--connect 地址` | 只连接。省略连接选项时用 `127.0.0.1:7310` |
| `--config .local/service.yaml` | 从受信服务配置读取 `listen`，与 `--connect` 二选一 |
| `--config .local/service.yaml --start` | 优先复用已有服务，仅在确认拒绝连接时允许按配置启动。连接失败时报告错误 |

`submit` 可从请求顶层的 `scheduler` 读取一个连接条件。`scheduler.config` 相对请求文件解析，必须显式传入指向同一文件的 `--config`。`scheduler.connect` 需与显式地址同源；携带 `--inputs` 或 `--token-env` 时须显式指定相同的 `--connect`。本次额度和优先级另写在 [`schedule`](../README.md#在当前进程调度)。

共享环境可在服务配置顶层加 `auth: {tokenEnv: JR_USER, adminTokenEnv: JR_ADMIN}`，服务进程从环境取得不同的值。客户端用 `--token-env JR_USER` 或 `--token-env JR_ADMIN` 选择权限。每个服务只承载同一数据授权范围，普通用户也能查询和控制该服务的其他批次。跨机器连接由部署方提供受信 HTTPS 入口，客户端必须指定 `--token-env`。

## 根据回执继续

- **提交**：`submit` 接受[请求文件或实例名加字符串](../README.md#写请求)。建议预先指定唯一的 `--id`，省略时自动生成。记录保留期间，同号、同内容返回原批次，同号异内容报 409。提交中断先查原号；404 表示该服务当前没有记录，连接或授权失败表示查询未成功。两者都无法证明上游未受理。
- **查看**：`list 0 20` 分页列批次，`status trial` 查看各项的版本、状态、等待原因和结果。`wait trial` 在整批状态离开 `queued`、`running` 后返回。逐项检查 `items`；`paused` 可恢复，`unconfirmed` 先核对原调用，只有 `done` 表示成功。
- **控制**：`pause trial second` 暂停新派发和新增占用，`resume trial second` 解除同范围暂停。共享调用只有在所有当前等待者都暂停时才受阻。`stop trial second` 请求停止，等实际收尾再看结算。`rerun trial second` 对已结算项按原绑定创建新批次和根调用。四条命令省略项名时作用于整批。

## 传入文件与取件

`submit --inputs` 允许客户端读取请求中声明的本地输入并向选定服务补传。先核对目标、路径和用途。客户端按服务声明的槽位解析 `$file`，相对路径以请求文件所在目录为准。客户端按摘要补齐缺件，再提交替换为 `{sha256, size}` 的请求；补件成功与整批接管是两步。

使用 `$library` 或 `$eagle` 时，由受信的调用程序通过 `client.submit(id, request, inputBase, {library, eagle})` 提供对应的解析器。回调接收 ID，核对授权后返回文件路径或其 Promise。省略 `inputBase` 时不读取本地输入。

插件向站点发布素材另需授权。若结果包含文件摘要，用 `fetch <SHA-256> <新文件路径>` 下载并校验，目标已存在时拒绝覆盖。完整示例见 [Generate](../examples/generate/README.md)。

## 管理服务

以下命令接在 `node src/cli.ts` 后，需要管理权。共享上限可以在业务满额时调整。

| 命令 | 效果 |
| --- | --- |
| `manage inspect` | 查看实例版本、可用性、共享上限、实际占用和派发状态 |
| `manage set-limit '{"name":"cpu","value":1}'` | 修改已有额度的上限，保留当前占用。加 `"dryRun":true` 只看拟议值和现状 |
| `manage register '{"name":"count","alias":"next"}'` | 用配置顶层 `catalog.next` 中已部署、带显式版本的受信模块描述切换新提交的绑定 |
| `manage unload '{"name":"count"}'` | 停用新提交对该名字的绑定，保留旧调用需要的版本 |
| `cleanup trial` | 只清理整批已结算记录。仍被其他批次引用时拒绝，外置文件另管 |
| `shutdown` | 关闭服务，等待收尾并保存状态，不代表上游取消 |

## 保存和恢复

服务先占用监听端口，再独占状态文件。文件不存在时按 `init` 初始化；存在时恢复已保存的额度、绑定、调用进度和结果。状态损坏时启动失败。配置、状态和可选日志分开保存，路径相对配置文件。

1. 重启前保留原入口模块、依赖及对应的 `init.plugins` 或 `catalog` 描述。服务按冻结版本核对入口文件与描述的摘要；版本不可用时先补齐原件。迁移先关闭原写入方，连同状态文件同级的 `blobs` 目录一起迁移。
2. 已完成项直接取结果。运行中断时，插件凭[已保存进度](../README.md#占用失败与接续)和 `resume` 接续。缺少接续依据或结果不明时，按 `unconfirmed` 核对外部事实，勿按超时或缺回执重发。

构建后运行 `node workflows/service.ts dist/just-run.min.mjs` 验证托管链路。分项查看[恢复](../workflows/recover.ts)、[宿主保存与版本切换](../workflows/host.ts)和[输入传输](../workflows/inputs.ts)。
