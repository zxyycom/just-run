# 用动作提交和查询

在其他 JR 项目里用 [`request` 和 `query`](../../plugins/just-run/service/jr.yaml) 直接取得回执对象。`request` 只做普通提交，`query` 也能查[待激活批次](batches.md#待激活)。

`global-jr batch` 对应的命令动作返回 `{stdout, stderr, exitCode}`。Python、Rust 用[语言客户端](../service/clients.md)；Node 可用[程序接口](../../packages/runtime/README.md)。

## 试跑计数请求

按[本机示例](batches.md#本机示例)启动计数服务，核对进程身份后保持终端一运行。以下在终端二操作，起点是含 `.local/service.yaml` 的工作目录。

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

本地预览只检查外层调用。要改试[有前置关系的批次](batches.md#一次提交有前置关系的任务)，把 `request` 换成 `relations.yaml` 的完整内容并使用新号。改用 `batch submit` 时只交内层请求文件。

## 客户端动作的输入和回执

| 需求 | 输入与返回 |
| --- | --- |
| 提交新工作 | `$svc.request` 必填 `id` 和普通请求对象 `request`，不传文件名。内层请求不接受 `scheduler`，动作不能授权[补传文件](files.md#授权本机附件)。省略 `wait` 时，服务接管后就返回 |
| 查询原单 | `run: {$svc.query: {config: ../.local/service.yaml, id: trial-text}}` 立即查原号，不传请求正文 |
| 等待原单 | 两个动作都可以在 `id` 旁写 `wait: true`。客户端查到批次不再是 `queued` 或 `running` 就返回，不改变提交内容 |

`request`、`query`、[执行控制动作](executions.md#程序入口)和[事件客户端动作](events.md#从请求上报)只连接已有服务：

- `config` 相对**调用时的工作目录**读取，与 `connect` 二选一。均省略时连 `127.0.0.1:7310`，不查具名实例。
- 只向受信目标发送凭据。动作不会取用本机管理密钥。仅设 `auth.local: true` 的实例要先由部署方[增配令牌身份](../service/instances.md#区分访问身份)，再用 `tokenEnv` 指定变量名。提交和查询用普通身份即可。

连接、授权或协议错误会使动作失败；查到失败项仍是一次成功查询。提交中断时用 `query` [查原号并逐项处理](batches.md#根据回执继续)。

试完从 `app/` 返回工作目录，按[本机示例](batches.md#本机示例)核对身份并关停自己的计数服务。跨项目续查和切换回调见[离线排序示例](../../examples/README.md#两个项目共用一次提交)。
