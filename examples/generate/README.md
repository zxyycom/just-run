# Generate 离线试跑

用合成字节和[回环上游](upstream.ts)核对同图复用、生成提交和中断后取件。在 Just Run 根目录按[本地调度](../../README.md#在当前进程调度)准备 Node.js 24.18+、依赖和调度内核。

```powershell
node workflows/generate.ts
bun run build
node workflows/delivery.ts
```

- [进程内工作流](../../workflows/generate.ts)让十条请求带相同内容，预期只存一份、向同一端点上传一次、生成十次；再核对换端点、链接失效和受理不明。
- [托管工作流](../../workflows/delivery.ts)把两个构建产物和外置 JS 放进临时目录，准备合成输入和服务配置，首次查单时关闭服务。重启后应续查 `job-1`，总计一次上传、一次提交、两次查单、一次取件。

## 选择素材来源

[托管请求](../hosted/request.yaml)的 `from` 是 `{$file: ./input.txt}`，`via` 是 `{$upload: {}}`。工作流通过 [`submit --inputs`](../../docs/hosting.md#传入文件与取件) 补齐服务端文件，服务接管后再按角色调用指名的上传器。

| 需要做什么 | 写法与结果 |
| --- | --- |
| 使用已有公开 URL | `from` 直接写不带凭据、查询或片段的 HTTP(S) 地址，省略 `via` |
| 使用托管文件 | `from` 使用 `{sha256, size}`，`via` 指名获准处理该角色的上传实例。生成结果为 `{id, files: [{sha256, size}]}` |
| 只上传 | 在本例配置下用 `run: {$upload: {from: {$file: ./input.txt}}}`，同样需要 `--inputs`，返回 `{url, sha256}` |

## 配置受信实例

程序直接注册 `createGenerate`、`createUpload` 返回的绑定。用配置加载时，参照[生成模块](../hosted/generate.mjs)和[上传模块](../hosted/upload.mjs)导出默认函数与各自的可选入口。托管工作流把导出的 `spec` 与 `module` 合并写进 `init.plugins`，保留版本、Schema、槽位和初始占用。站点、模型、允许的上传角色、授权回调和存储根由受信代码提供；本例的 `root` 指向状态文件同级的 `blobs`。

- [生成渠道](../../plugins/generate/channel.ts)实现 `submit` 和 `query`。`comfy` 接收构造工作流的函数。输出下载限于本源及 `outputOrigins`；续取时按任务号重查链接，核对文件顺序和引用指纹。
- [示例上传器](../../plugins/generate/upload.ts)要求专用内容端点按账号隔离。对 `endpoint/<sha256>` 做 HEAD，200 需带引号的 SHA-256 ETag 和匹配的 Content-Length，404 或 410 表示缺件。都须返回 `X-Upload-Generation`，同代首传前后不变，失效后换新代号。PUT 携代号和 `If-None-Match: *`，写后再核验。查重键包含摘要、端点、非秘密账号标识 `scope` 和代号。核验不确定时停止补传。

## 按阶段接续

[生成插件](../../plugins/generate/generate.ts)准备素材时不占生成额度。提交前同时申请 `submit`（默认 `{submit: 1}`）和 `inFlight`（默认空）。托管示例为后者配置 `{in_flight: 1}`。

| 已保存的阶段 | 恢复动作 |
| --- | --- |
| `preparing` | 重新准备素材，复核授权。此阶段可确认取消生成 |
| `sending` 或 `unknown` | 保留在途额度，按 `attempt` 对账。受信 `reconcile(attempt, signal)` 仅凭核实结果返回 `{id}` 或 `"rejected"`。没有结论时保留原项，不重提 |
| `running` | 只持有在途额度，按原任务号续查 |
| `collecting` | 已保存输出引用，释放在途额度，按摘要复核已取文件，只补缺件 |

明确拒单、上游明确失败或完成后输出引用无效时，插件用 [`ctx.fail`](../../README.md#占用失败与接续) 结束本次调用。查单断连或身份不匹配时继续查原单。

## 多个上传目标

同一项需要多个上传器时，生成插件在读取前和首次发布前分别用 `ctx.checkPermission(via)` 检查指名目标。这个同步检查只访问当前冻结的绑定；实际发布仍核对授权。自定义上传器可像[随仓上传器](../../plugins/generate/upload.ts)那样在默认函数上提供 `checkPermission`，未获准时抛错。没有该检查的自定义插件自行负责访问控制。
