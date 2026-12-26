# 提交请求、查询回执和管理服务

服务接管请求后，提交方可以退出，稍后[按回执查结果](#按回执继续)。接管不代表执行成功。

- **在终端提交**：用 `global-jr batch` [连接服务、提交和查询批次](hosting/batches.md)。还没有服务时，可先试[本机计数示例](hosting/batches.md#本机示例)。
- **在 JR 请求里取得回执对象**：用随版客户端动作，先[离线预览](#先预览一次查询)，再[提交计数请求](hosting/batch-actions.md#试跑计数请求)。
- **从应用调用**：Node 用 [Runtime](../runtime/README.md#连接服务)；Python 和 Rust 可在[本机提交单个动作并互查结果](clients.md)。
- **让多个项目共用服务**：由管理员[配置实例、开放动作和检查运行状态](#部署和维护服务)。

## 先预览一次查询

在受信目录的 `jr.yaml` 中，按[随版路径](../README.md#组合随版工具动作)把 `plugins/just-run/service/jr.yaml` 绑定为 `svc`。在同目录保存 `query.yaml`：

```yaml
run:
  $svc.query: {connect: "127.0.0.1:7310", id: trial-text}
```

运行 `global-jr preview query.yaml`。核对首项的 `action` 是 `svc.query`，`input.id` 是 `trial-text`。预览加载模块并检查外层请求，无需启动服务。

实际查询前，把地址和提交号换成自己的值，按[客户端授权要求](hosting/batch-actions.md#客户端动作的输入和回执)准备身份。随版清单只提供连接已有服务的客户端动作，不用于挂载服务命令。

## 按回执继续

- **提交号**：`request` 提交，`query` 续查。按[各项状态](hosting/batches.md#根据回执继续)取结果或处理暂停、失败。提交中断时先查原号，不换号重投。
- **执行号**：[跨批次选择执行](hosting/executions.md)，用 `queryExecutions` 查询、`controlExecutions` 控制。回包丢失时用 `queryControl` [按操作号续查](hosting/executions.md#程序入口)。

## 部署和维护服务

用 `global-jr service` [创建本机实例并分配权限](instances.md)。管理员可[接入项目](attachments.md)开放动作和规则，也可为已有动作[添加触发规则](hosting/events.md)。

已有服务先[检查管理视图](hosting/management.md#检查目标服务)，再按等待原因调整队列、额度或处理停发。重启或升级前先[核对状态和备份](hosting/recovery.md#保存和恢复)。

从源码组合时，只按地址提交和查询可用[独立客户端](remote/README.md)；服务端、实例管理和命令入口见[源码包的导出](package.json)。
