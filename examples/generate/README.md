# Generate 回环试跑与接续

本页用 `createGenerate`、`createUpload` 和[回环上游](upstream.ts)验证上传复用、独立生成和中断接续。站点和模型由受信实例固定，生成请求只需提供 `prompt` 即可试跑。

如果安装的是[公开 Generate 项目](../../plugins/generate/README.md#托管生成)，动作必须传 `profile`、`model` 和 `prompt`，结果是 `{files}`。本页的 `via`、`inFlight` 和 `attempt` 只属于工厂示例。目录中的 [offline.mjs](offline.mjs) 是公开项目的同步渠道，供[离线试跑](../../plugins/generate/README.md#从源码试跑)使用。

按[从本仓运行](../../docs/development/guide.md#从本仓运行)安装依赖，在 Just Run 根目录选择工作流。排查原单见[按阶段接续](#按阶段接续)；接入渠道或图床见[提交分类与上传协议](references/protocol.md)。

| 命令 | 核对结果 |
| --- | --- |
| [`node workflows/generate.ts`](../../workflows/generate.ts) | 十条同图请求复用同一上传实例，只存一份、上传一次、生成十次；断连后按原单对账 |
| [`node workflows/faults.ts`](../../workflows/faults.ts) | 第二次未知错误后重启，第三次仍停发；异站和在途任务继续，恢复后只补等待项 |
| [`node workflows/delivery.ts`](../../workflows/delivery.ts) | 先用 [`bun run build`](../../docs/development/guide.md#维护与复跑) 构建。首次查单时关闭服务，重启后续查 `job-1`：上传一次、提交一次、查单两次、取件一次 |

## 选择素材来源

`delivery.ts` 自动在临时目录中准备 `input.txt`、端口和服务配置。[托管请求](../hosted/request.yaml)用 `from: {$file: ./input.txt}` 通过 [`submit --inputs`](../../docs/hosting/files.md#传入文件与取件) 补齐服务端文件。服务接管后才按 `via: {$upload: {}}` 调用获准发布该角色素材的上传器。

| 需要做什么 | 写法与结果 |
| --- | --- |
| 使用已有公开 URL | `from` 直接写不带凭据、查询或片段的 HTTP(S) 地址，省略 `via` |
| 使用托管文件 | `from` 写 `{sha256, size}`，`via` 指名上传实例 |
| 只上传 | 在本例配置下用 `run: {$upload: {from: {$file: ./input.txt}}}`，同样需要 `--inputs`，返回 `{url, sha256}` |

两种来源的生成结果均为 `{id, files: [{sha256, size}]}`。这里的 `id` 是上游任务号，查托管回执仍用 `submit` 的提交号。

## 配置受信实例

[传给托管服务](../../docs/hosting/files.md#传入文件与取件)、发布到图床和提交给生成渠道分别授权。更换图床或账号时，即使摘要相同，也要在新目标下核对权限和上传结果。原上传结果不明时，只按[原端点和代号核验](references/protocol.md#图床停发)，不重发 PUT。

在程序中可直接注册 `createGenerate`、`createUpload` 返回的绑定。用配置加载时，参照[生成模块](../hosted/generate.mjs)和[上传模块](../hosted/upload.mjs)导出默认函数与各自的可选入口。托管工作流把导出的 `spec` 与 `module` 合并写进 `init.plugins`，保留版本、Schema、槽位和初始占用。站点、模型、允许的上传角色、授权回调和存储根由受信代码提供；本例的 `root` 指向状态文件同级的 `blobs`。

- [生成渠道](../../plugins/generate/channel.ts)实现 `submit` 和 `query`。`comfy` 接收构造工作流的函数。下载限于本源及 `outputOrigins`。这里由 `createGenerate` 在收到 `pending` 后等待并再次查单，和[公开项目的 query() 约定](../../plugins/generate/README.md#异步查单)不同。
- 生成插件在读取来源前和首次发布前分别用 `ctx.checkPermission(via)` 同步检查所有指名目标。自定义上传器可在默认函数上提供 `checkPermission`，未获准时抛错。检查只访问冻结绑定，实际发布仍由上传器核对授权。

## 按阶段接续

[生成插件](../../plugins/generate/generate.ts)准备素材时不占生成额度。提交前同时申请 `submit`（默认 `{submit: 1}`）和 `inFlight`（默认空），两者的额度名须分开并在共享 `limits` 声明。托管示例为后者配置 `{in_flight: 1}`。

提交请求结束后归还 `submit`。只要上游还可能在执行，就保留 `inFlight`；明确拒单或确认上游结束后才可释放。这样下一项能使用空出的提交名额，同时仍受在途上限约束。占用调整失败时按[插件占用规则](../../docs/plugins/usage.md#占用失败与接续)保留原用量并等待重试。

| 已保存的阶段 | 恢复动作 |
| --- | --- |
| `preparing` | 重新准备素材，复核授权。此阶段可确认取消生成 |
| `sending` 或 `unknown` | 释放提交额度，保留在途额度。按本次尝试号 `attempt` 对账，不重新提交 |
| `running` | 只持有在途额度，按原任务号续查 |
| `collecting` | 释放在途额度，按摘要复核已取文件；缺件时用原任务号重查链接，核对文件顺序和引用指纹后补取 |

`sending` 在外发前保存，只证明有提交意图。`attempt` 是 `createGenerate` 在本地生成的尝试号，不会自动传给上游，不能当作上游任务号或幂等键。只有能把这次尝试与上游记录可靠对应时，受信的 `reconcile(attempt, signal)` 才能返回 `{id}`（上游任务号）或 `"rejected"`（确认未受理）。未配置回调或无法确认时保留原项；管理员解除停发不能代替对账。

明确拒单、上游明确失败或完成后输出引用无效时，插件用 [`ctx.fail`](../../docs/plugins/usage.md#占用失败与接续) 结束本次调用。查单断连或身份不匹配时继续查原单。
