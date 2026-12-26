# 提交请求、查询回执和管理服务

在终端用 `global-jr batch` [提交和查询批次](../../docs/hosting/batches.md)，用 `global-jr service` [管理本机实例](../../docs/service/instances.md)。在 JR 请求里要拿到回执对象，用下面的客户端动作。

## 先预览一次查询

在受信目录的 `jr.yaml` 中，按[随版路径](../README.md#组合随版工具动作)把 `plugins/just-run/service/jr.yaml` 绑定为 `svc`。在同目录保存 `query.yaml`：

```yaml
run:
  $svc.query: {connect: "127.0.0.1:7310", id: trial-text}
```

运行 `global-jr preview query.yaml`。核对首项的 `action` 是 `svc.query`，`input.id` 是 `trial-text`。预览加载模块并检查外层请求，无需启动服务。

实际查询前，把地址和提交号换成自己的值，按[客户端授权要求](../../docs/hosting/batch-actions.md#客户端动作的输入和回执)准备身份。客户端动作只连接已有服务；按名称选择或启动实例用终端命令。

## 按回执继续

- 有提交号：用 `query` 续查。新工作用 `request` 提交，返回的批次回执中逐项检查 `status` 和 `result`。见[试跑计数请求](../../docs/hosting/batch-actions.md#试跑计数请求)。
- 有执行号：用 `queryExecutions` 查执行，`controlExecutions` 发出控制，`queryControl` 按控制号续查。见[按执行操作](../../docs/hosting/executions.md#程序入口)。

从 Node 应用接入见 [Runtime](../runtime/README.md)。维护源码时，只按地址连接可直接用[独立客户端](remote/README.md)；服务端、实例管理和命令入口见[源码包的导出](package.json)。
