# Python 与 Rust 客户端的 HTTP 与 JSON 契约

本文用于核对 JR HTTP 协议 1 的单动作请求、响应和错误。安装、提交与跨进程续查见[客户端指南](clients.md)。

## 建立连接

每次提交或查询作业前，先匿名 `GET /health`。两个客户端都使用直连 HTTP/1.1，不跟随跳转或重连重发。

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
  按[提交号和重放规则](../hosting/batches.md#提交新批次)查重。同号换内容或用普通提交重放待激活批次，返回 409。
- **查询**：`GET /jobs/{id}`，不带正文。

正常响应为 200，提交号须与请求一致。响应只含一个 `default` 项，批与项应为同一已知状态。`done` 必须有 `result`。例如：

```json
{"id":"sample","status":"done","items":[{"id":"default","taskId":"t1","executionId":"e1","status":"done","result":5}]}
```

探活声明 `executionControl: 1` 时，项中必须有有效的 `taskId` 和 `executionId`；否则可同时省略。
只给一个或格式错误均报 `protocol`。用 [JR 命令查原回执](../hosting/batches.md#根据回执继续)可看接管身份、进度和等待原因。

错误正文为 `{"error":"说明"}`，按状态码分类。400/413/415 分别表示输入、大小或媒体类型错误，401/403 表示授权失败。
404 表示查无记录，409 表示冲突，412 表示实例不符，5xx 表示服务错误。

## 传输和数值边界

所有响应（含错误）必须含 `X-Just-Run: 1` 和 `Content-Type: application/json`（允许 charset）。
正文按 `Content-Length` 读取，或使用无扩展、无尾字段的 `Transfer-Encoding: chunked`。

每块数据后必须有 CRLF，最后以 `0\r\n\r\n` 结束；即使 JSON 已完整，分隔符错误或缺末尾空行也按协议错误处理。

仅发送 UTF-8 JSON，字符串键唯一，不带文件上传或连接配置；[引用与合并](../execution/requests.md#引用与合并)由服务解释。
两个客户端都按完整 JSON 正文检查嵌套深度（根为 0，最多 100）。请求上限 1 MiB，未压缩响应上限 16 MiB。

数字必须有限且绝对值不超过 `9007199254740991`，浮点按双精度处理；精确大整数或金额请与动作约定用字符串。

Rust 输入是 `&Value`。构造动态浮点值时先用 `jr_client::number(x)?`，直接把 NaN 或无穷交给 `json!` 会在调用前变成 null。
启用同版 `serde_json` 的 `arbitrary_precision` 时，小数仍为 `Value::Number`，数值范围不变。
