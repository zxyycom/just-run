# Generate 回环试跑与接续

这个示例复现生图 CLI 的一个常见需求：十项请求共用一张参考图，只上传一次，分别生成十次。它使用合成字节和[回环上游](upstream.ts)，无需真实素材或站点账号。

在 Just Run 根目录按[运行环境](../../README.md#运行三镜头示例)安装依赖。按目标选择工作流；排查原单直接看[按阶段接续](#按阶段接续)。

| 命令 | 核对结果 |
| --- | --- |
| [`node workflows/generate.ts`](../../workflows/generate.ts) | 十条同图请求复用同一上传实例，只存一份、上传一次、生成十次；断连后按原单对账 |
| [`node workflows/faults.ts`](../../workflows/faults.ts) | 第二次未知错误后重启，第三次仍停发；异站和在途任务继续，恢复后只补等待项 |
| [`node workflows/delivery.ts`](../../workflows/delivery.ts) | 先用 [`bun run build`](../../README.md#维护与复跑) 构建。首次查单时关闭服务，重启后续查 `job-1`：上传一次、提交一次、查单两次、取件一次 |

## 选择素材来源

`delivery.ts` 在临时目录中准备 `input.txt`、端口和服务配置。[托管请求](../hosted/request.yaml)用 `from: {$file: ./input.txt}` 通过 [`submit --inputs`](../../docs/hosting.md#传入文件与取件) 补齐服务端文件。服务接管后才按 `via: {$upload: {}}` 调用获准发布该角色素材的上传器。

| 需要做什么 | 写法与结果 |
| --- | --- |
| 使用已有公开 URL | `from` 直接写不带凭据、查询或片段的 HTTP(S) 地址，省略 `via` |
| 使用托管文件 | `from` 写 `{sha256, size}`，`via` 指名上传实例 |
| 只上传 | 在本例配置下用 `run: {$upload: {from: {$file: ./input.txt}}}`，同样需要 `--inputs`，返回 `{url, sha256}` |

两种来源的生成结果均为 `{id, files: [{sha256, size}]}`。这里的 `id` 是上游任务号，查托管回执仍用 `submit` 的提交号。

## 配置受信实例

先区分[把文件交给托管服务](../../docs/hosting.md#传入文件与取件)、允许上传器把素材发布到某个目标、允许生成渠道提交请求这三个动作。更换图床或账号时，即使摘要相同，也要在新目标下核对权限和上传结果。若原上传是否生效还不清楚，先按[原端点和代号核验](#图床停发)，不要另发一次 PUT 试探。

程序直接注册 `createGenerate`、`createUpload` 返回的绑定。用配置加载时，参照[生成模块](../hosted/generate.mjs)和[上传模块](../hosted/upload.mjs)导出默认函数与各自的可选入口。托管工作流把导出的 `spec` 与 `module` 合并写进 `init.plugins`，保留版本、Schema、槽位和初始占用。站点、模型、允许的上传角色、授权回调和存储根由受信代码提供；本例的 `root` 指向状态文件同级的 `blobs`。

- [生成渠道](../../plugins/generate/channel.ts)实现 `submit` 和 `query`。`comfy` 接收构造工作流的函数。下载限于本源及 `outputOrigins`。
- 同一项有多个上传目标时，生成插件在读取来源前和首次发布前分别用 `ctx.checkPermission(via)` 同步检查所有指名目标。自定义上传器可在默认函数上提供 `checkPermission`，未获准时抛错。检查只访问冻结绑定，实际发布仍由上传器核对授权。

## 给提交错误分类

`createGenerate` 只统计生成提交。站点、账号和图床按[依赖名](../../README.md#插件如何报告故障)共享状态。不同依赖须用不同名称；凭据、签名链接、回包原文或异常文本不得写入名称、进度、状态或日志。阈值和解禁见[按依赖停发与恢复](../../docs/hosting.md#按依赖停发与恢复)。

| 配置 | 默认范围 | 何时显式命名 |
| --- | --- | --- |
| `faults.site` | 站点 `origin` | 多个入口共用同一故障范围 |
| `faults.account` | 站点、实例名 `ctx.action` 和版本的组合 | 多个实例或版本共用账号时指定相同名称 |
| 上传器的 `faultName` | 含路径的完整 `endpoint` | 多个端点应一起停发 |

1. 渠道返回 `kind: "pending"` 或 `kind: "acceptance-unknown"` 时，若 `taskId` 有效且 `model` 省略或匹配，直接打断站点计数并续查，跳过分类。
2. 其余提交结果由受信 JS 中的 `faults.classify` 同步解释。它接收 `{reply}` 或 `{error}`，分别封装渠道 `submit` 的返回值和外发后的异常。分类决定后续停发，不改写本次受理事实。
3. 未配置分类器、返回 `undefined` 或分类器抛错时，普通 `kind: "rejected"` 打断计数；未解释的 5xx 拒单、受理不明和外发异常按站点计一次 `unknown`。例如随仓 [`comfy`](../../plugins/generate/channel.ts) 将 HTTP 429 视为受理不明；其他渠道若明确返回普通拒单则打断计数。

以下 `reply.body.code` 仅是[故障工作流的合成样例](../../workflows/faults.ts)。按实际渠道返回结构选择分类：

| 样例 | `classify` 返回值 | 影响 |
| --- | --- | --- |
| `OUTAGE` | `site-offline` | 立即停该站 |
| `UNPAID`、`INVALID_KEY` | 分别为 `account-unpaid`、`credential-invalid` | 只停对应账号，打断站点计数 |
| `NON_SYSTEM` | `ignored` | 已识别的非系统错误，打断站点计数 |
| 未识别故障 | `unknown` | 站点累计一次 |

### 图床停发

[`createUpload`](../../plugins/generate/upload.ts) 使用按账号隔离、以 `/` 结尾的专用端点。查重键包含摘要、端点、非秘密账号标识 `scope` 和代号 `X-Upload-Generation`。代号在同代首传前后不变，失效后换新。

1. 对 `endpoint/<sha256>` 发 HEAD。200 须带代号、加引号的 SHA-256 ETag 和匹配的 Content-Length；确认有效打断计数。只有上传前带代号的 404 或 410 表示缺件，不打断计数。
2. 缺件时 PUT 携代号和 `If-None-Match: *`。成功或收到 412 后，须再用 HEAD 确认同代文件有效。中断后若已保存 `uploading`，只核验原端点、账号范围、摘要和代号，不重发 PUT。

协议用响应头 `X-Upload-Fault: upload-offline` 明示停服并立即停该图床。单有 HTTP 503、429 或写后核验缺件、换代，均按 `unknown` 处理。停发期间可核验已发的上传；直接使用已有 URL 且省略 `via` 的请求仍可提交。

需要合并并发上传时，复用同名同版的上传实例。不同实例即使指向同一端点，也可能分别发出条件 PUT。

## 按阶段接续

[生成插件](../../plugins/generate/generate.ts)准备素材时不占生成额度。提交前同时申请 `submit`（默认 `{submit: 1}`）和 `inFlight`（默认空），两者的额度名须分开并在共享 `limits` 声明。托管示例为后者配置 `{in_flight: 1}`。

提交请求结束后归还 `submit`。只要上游还可能在执行，就保留 `inFlight`；明确拒单或确认上游结束后才可释放。这样下一项能使用空出的提交名额，同时仍受在途上限约束。占用调整失败时按[插件占用规则](../../README.md#占用失败与接续)保留原用量并等待重试。

| 已保存的阶段 | 恢复动作 |
| --- | --- |
| `preparing` | 重新准备素材，复核授权。此阶段可确认取消生成 |
| `sending` 或 `unknown` | 释放提交额度，保留在途额度。按本次尝试号 `attempt` 对账，不重新提交 |
| `running` | 只持有在途额度，按原任务号续查 |
| `collecting` | 释放在途额度，按摘要复核已取文件；缺件时用原任务号重查链接，核对文件顺序和引用指纹后补取 |

`attempt` 是本地尝试号。受信的 `reconcile(attempt, signal)` 仅凭核实结果返回 `{id}`（上游任务号）或 `"rejected"`。未配置对账回调或无法确认时保留原项；管理员解除停发不能代替对账。

明确拒单、上游明确失败或完成后输出引用无效时，插件用 [`ctx.fail`](../../README.md#占用失败与接续) 结束本次调用。查单断连或身份不匹配时继续查原单。
