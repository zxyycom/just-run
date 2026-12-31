# 提交请求、查询回执和管理服务

服务接管请求后，提交方可以退出，稍后[按回执查结果](#按回执继续)。接管不代表执行成功。

- **在终端提交**：用 `global-jr batch` [连接服务、提交和查询批次](docs/requests/batches.md)。还没有服务时，可先试[本机计数示例](examples/count.md)。
- **在 JR 请求里取得回执对象**：用随版客户端动作，先[离线预览](#先预览一次查询)，再[提交计数请求](docs/requests/actions.md#试跑计数请求)。
- **跟踪其他进程的提交**：断线前用 [`global-jr batch events` 建立起点](docs/requests/batches.md#续读批次事件)，重连后补读仍保留的变化，按接管身份区分同号新单和已清理的原单。
- **向已有服务上报观测值或事件**：用 [Events 动作](../events/README.md#向已有服务上报)。由管理员[授权上报](docs/operations/instances.md#为监测项目授权上报)并[核对触发批次](docs/operations/events.md#控制规则和批次)。
- **从应用调用**：Node 用 [Runtime](../runtime/README.md#连接服务) 取业务结果；从源码按地址提交并读取整批回执用 [Remote](remote/README.md)。Python 和 Rust 可在[本机提交单个动作并互查结果](docs/clients/python-rust.md)。
- **让多个项目共用服务**：由管理员[配置实例、开放动作和检查运行状态](#部署和维护服务)。

## 先预览一次查询

在受信目录的 `jr.yaml` 中，按[随版路径](../README.md#组合随版工具动作)把 `plugins/just-run/service/jr.yaml` 绑定为 `svc`。在同目录保存 `query.yaml`：

```yaml
run:
  $svc.query: {connect: "127.0.0.1:7310", id: trial-text}
```

运行 `global-jr preview query.yaml`。核对首项的 `action` 是 `svc.query`，`input.id` 是 `trial-text`。预览加载模块并检查外层请求，无需启动服务。

实际查询前，把地址和提交号换成自己的值，按[客户端授权要求](docs/requests/actions.md#客户端动作的输入和回执)准备身份。随版清单只提供连接已有服务的客户端动作，不用于挂载服务命令。

## 按回执继续

- **提交号**：`request` 提交，`query` 续查。按[各项状态](docs/requests/batches.md#根据回执继续)取结果或处理暂停、失败。提交中断时先查原号，不换号重投。
- **执行号**：[跨批次选择执行](docs/requests/executions.md)，用 `queryExecutions` 查询、`controlExecutions` 控制。回包丢失时用 `queryControl` [按操作号续查](docs/requests/executions.md#程序入口)。
- **输入或结果文件**：[授权本机附件、补传和取件](docs/requests/files.md)。按提交号核对目标批次，按摘要识别文件。

## 部署和维护服务

用 `global-jr service` [创建本机实例并分配权限](docs/operations/instances.md)。管理员可[接入项目](docs/operations/attachments.md)开放动作和规则，也可为已有动作[添加触发规则](docs/operations/events.md)。

已有服务先[检查管理视图](docs/operations/management.md#检查目标服务)，再按等待原因[调整队列](docs/operations/queue.md)、[管理共享额度](docs/operations/limits.md)或[处理停发](docs/operations/recovery.md)。重启或升级前先[核对状态和备份](docs/operations/recovery.md#保存和恢复)。

从源码组合服务端、实例管理和命令时，见[源码包的导出](package.json)。
