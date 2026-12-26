# Python 与 Rust 客户端的 HTTP 与 JSON 契约

Python 和 Rust 客户端 `0.1.0` 使用 JR HTTP 协议 1。下文只说明这两个包如何提交单个动作和校验回执。安装和跨进程续查见[客户端指南](python-rust.md)；多项任务用[批次命令](../requests/batches.md)。

## 建立连接

按[连接要求](python-rust.md#准备连接)选定受信回环地址和预期实例。每次提交或查询作业前，先匿名 `GET /health`。两个客户端都使用直连 HTTP/1.1，不跟随跳转或重连重发。

配置了令牌时，匿名响应须同时满足三个条件：状态码 401、有效的 JSON 错误和唯一且与预期一致的 `X-Just-Run-Instance` 响应头。
实例不符报 `identity`，缺头或重复报 `protocol`；均不发令牌。

验证通过后，客户端才在**同一条连接**上带 `Authorization: Bearer <令牌>` 再次探活。

成功探活返回 200。例如：

```json
{"service":"just-run","version":1,"instance":"864f60a0-f860-486a-930b-5bb4c32741ca","admin":false}
```

核对服务名、版本、期望实例和布尔权限标志后，沿用该连接和身份请求作业。
请求头 `X-Just-Run-Instance` 填预期实例号。服务在处理作业前核对，不符返回 412。

## 提交与查询

- **提交**：`PUT /jobs/{id}`，`Content-Type: application/json`，正文如 `{"run":{"$count":"hello"}}`。
  按[提交号和重放规则](../requests/batches.md#提交新批次)查重。同号换内容或用普通提交重放待激活批次，返回 409。
- **查询**：`GET /jobs/{id}`，不带正文。

两个客户端要求正常响应为 200，提交号与请求一致。`items` 中只能有一个 `default` 项，批与项应为同一已知状态。`done` 必须有 `result`。例如：

```json
{"id":"sample","status":"done","items":[{"id":"default","taskId":"t1","executionId":"e1","status":"done","result":5}]}
```

探活声明 `executionControl: 1` 时，项中必须有有效的 `taskId` 和 `executionId`；否则可同时省略。
只给一个或格式错误均报 `protocol`。用 [JR 命令查原回执](../requests/batches.md#根据回执继续)可看接管身份、进度和等待原因。

错误正文为 `{"error":"说明"}`，按状态码分类。400/413/415 分别表示输入、大小或媒体类型错误，401/403 表示授权失败。
404 表示查无记录，409 表示冲突，412 表示实例不符，5xx 表示服务错误。

## 传输和数值边界

所有响应（含错误）必须含 `X-Just-Run: 1` 和 `Content-Type: application/json`（允许 charset）。
正文按 `Content-Length` 读取，或使用无扩展、无尾字段的 `Transfer-Encoding: chunked`。

每块数据后必须有 CRLF，最后以 `0\r\n\r\n` 结束；即使 JSON 已完整，分隔符错误或缺末尾空行也按协议错误处理。

仅发送 UTF-8 JSON，字符串键唯一，不带文件上传或连接配置；[引用与合并](../../../dsl/docs/requests.md#引用与合并)由服务解释。
两个客户端都按完整 JSON 正文检查嵌套深度（根为 0，最多 100）。请求上限 1 MiB，未压缩响应上限 16 MiB。

数字必须有限且绝对值不超过 `9007199254740991`，浮点按双精度处理；精确大整数或金额请与动作约定用字符串。用 Rust 构造浮点输入时[先检查数值再转 JSON](python-rust.md#rust)。
