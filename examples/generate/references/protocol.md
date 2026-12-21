# Generate 提交分类与上传协议

以下约定适用于[回环示例的受信实例](../README.md#配置受信实例) `createGenerate` 和 `createUpload`。接入公开项目用 [Provider 渠道约定](../../../plugins/generate/README.md#渠道实现约定)。服务端的计数阈值和恢复操作见[按依赖停发与恢复](../../../docs/hosting/recovery.md#按依赖停发与恢复)。

## 给提交错误分类

`createGenerate` 按提交回包顺序统计站点故障，异站成功、查单和取件不影响该站计数。站点、账号和图床按[依赖名](../../../docs/plugins/usage.md#插件如何报告故障)共享状态。不同依赖须用不同名称；凭据、签名链接、回包原文或异常文本不得写入名称、进度、状态或日志。

| 配置 | 默认范围 | 何时显式命名 |
| --- | --- | --- |
| `faults.site` | 站点 `origin` | 多个入口共用同一故障范围 |
| `faults.account` | 站点、实例名 `ctx.action` 和版本的组合 | 多个实例或版本共用账号时指定相同名称 |
| 上传器的 `faultName` | 含路径的完整 `endpoint` | 多个端点应一起停发 |

1. 渠道返回 `kind: "pending"` 或 `kind: "acceptance-unknown"` 时，若 `taskId` 有效且 `model` 省略或匹配，直接打断站点计数并续查，跳过分类。
2. 其余提交结果由受信 JS 中的 `faults.classify` 同步解释。它接收 `{reply}` 或 `{error}`，分别封装渠道 `submit` 的返回值和外发后的异常。分类决定后续停发，不改写本次受理事实。
3. 未配置分类器、返回 `undefined` 或分类器抛错时，普通 `kind: "rejected"` 打断计数；未解释的 5xx 拒单、受理不明和外发异常按站点计一次 `unknown`。例如随仓 [`comfy`](../../../plugins/generate/channel.ts) 将 HTTP 429 视为受理不明；其他渠道若明确返回普通拒单则打断计数。

[Generate](../../../plugins/generate/faults.ts) 在停发时结束本轮计数。旧请求的迟到回包仍用于核对原单，恢复后不会打断新一轮计数或再次触发停发。

以下 `reply.body.code` 仅是[故障工作流的合成样例](../../../workflows/faults.ts)。按实际渠道返回结构选择分类：

| 样例 | `classify` 返回值 | 影响 |
| --- | --- | --- |
| `OUTAGE` | `site-offline` | 立即停该站 |
| `UNPAID`、`INVALID_KEY` | 分别为 `account-unpaid`、`credential-invalid` | 只停对应账号，打断站点计数 |
| `NON_SYSTEM` | `ignored` | 已识别的非系统错误，打断站点计数 |
| 未识别故障 | `unknown` | 站点累计一次 |

## 图床停发

[`createUpload`](../../../plugins/generate/upload.ts) 使用按账号隔离、以 `/` 结尾的专用端点。查重键包含摘要、端点、非秘密账号标识 `scope` 和代号 `X-Upload-Generation`。代号在同代首传前后不变，失效后换新。

1. 将文件的 SHA-256 追加到 `endpoint` 后发 HEAD。200 须带代号、加引号的 SHA-256 ETag 和匹配的 Content-Length；确认有效打断计数。只有上传前带代号的 404 或 410 表示缺件，不打断计数。
2. 缺件时 PUT 携代号和 `If-None-Match: *`。成功或收到 412 后，须再用 HEAD 确认同代文件有效。中断后若已保存 `uploading`，只核验原端点、账号范围、摘要和代号，不重发 PUT。

协议用响应头 `X-Upload-Fault: upload-offline` 明示停服并立即停该图床。单有 HTTP 503、429 或写后核验缺件、换代，均按 `unknown` 处理。停发期间可核验已发的上传；直接使用已有 URL 且省略 `via` 的请求仍可提交。

需要合并并发上传时，复用同名同版的上传实例。不同实例即使指向同一端点，也可能分别发出条件 PUT。
