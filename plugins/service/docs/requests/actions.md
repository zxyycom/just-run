# 用动作提交和查询

在 JR 请求里用 [`request` 和 `query`](../../jr.yaml) 直接取得批次回执。`global-jr batch` 对应的命令动作则返回 `{stdout, stderr, exitCode}`。没有服务时可先[预览查询](../../README.md#先预览一次查询)。

## 试跑计数请求

按[本机示例](../../examples/count.md)启动计数服务，核对进程身份后保持终端一运行。以下在终端二操作，起点是含 `.local/service.yaml` 的工作目录。

从完整发行版复制 `plugins/just-run/service/` 到工作目录，保留原布局，目录内应有 `jr.yaml` 和 `actions.mjs`。新建 `app/jr.yaml`：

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

进入 `app/`，用 `global-jr preview send.yaml` 核对外层动作和输入，再用 `global-jr run send.yaml` 提交。

返回数组首项的 `result` 是回执，`id` 为 `trial-text`，其中 `items[0].status` 为 `done`，`items[0].result` 为 `5`。

留在 `app/`，将下表“查询原单”一行的完整请求保存为 `query.yaml`，执行 `global-jr run query.yaml`。核对提交号和结果与上次一致。

本地预览只检查外层调用。要改试[有前置关系的批次](../../examples/count.md#一次提交有前置关系的任务)，把 `request` 换成 `relations.yaml` 的完整内容并使用新号。改用 `batch submit` 时只交内层请求文件。

## 客户端动作的输入和回执

| 需求 | 输入与返回 |
| --- | --- |
| 提交新工作 | `$svc.request` 只做普通提交，必填 `id` 和请求对象 `request`，不传文件名。内层请求不接受 `scheduler`，动作不能授权[补传文件](files.md#授权本机附件)。省略 `wait` 时，服务接管后就返回 |
| 查询原单 | `run: {$svc.query: {config: ../.local/service.yaml, id: trial-text}}` 立即查原号，不传请求正文。也能查[待激活批次](batches.md#待激活) |
| 等待原单 | 两个动作都可以在 `id` 旁写 `wait: true`。客户端查到批次不再是 `queued` 或 `running` 就返回，不改变提交内容 |

`request`、`query`、[执行控制动作](executions.md#程序入口)和[事件客户端动作](../../../events/README.md#向已有服务上报)只连接已有服务：

- `config` 相对**调用时的工作目录**读取，与 `connect` 二选一。均省略时连 `127.0.0.1:7310`，不查具名实例。
- 只向受信目标发送凭据。跨机须用 HTTPS，所有 HTTPS 连接都要用 `tokenEnv` 指定令牌变量名。
- 动作不读取本机管理密钥。仅设 `auth.local: true` 的实例须由部署方先[增配令牌身份](../operations/instances.md#区分访问身份)。提交和查询用普通身份即可。

连接、授权或协议错误会使动作失败；查到失败项仍是一次成功查询。提交中断时用 `query` [查原号并逐项处理](batches.md#根据回执继续)。

试完从 `app/` 返回工作目录，按[本机示例](../../examples/count.md)核对身份并关停自己的计数服务。跨项目续查和切换回调见[离线排序示例](../../../../examples/service/README.md)。
