# 传入文件与取件

向[已选服务](batches.md#准备与连接)提交本机文件前，先[核准读取范围](#授权本机附件)，再用 `batch submit --inputs`。下载结果用 `service fetch` 从原服务[按摘要取件](#按摘要取件)。

## 判断是否需要补传

同一身份在同一服务按同一摘要查询或下载附件时，服务对相同的存储情况分类一致：

| HTTP 响应与原因 | `batch submit --inputs` 发单前查询（`HEAD`） | `service fetch` 下载（`GET`） |
| --- | --- | --- |
| 200：内容与摘要相符 | 复用副本，不上传 | 流式下载并校验摘要 |
| 404：文件缺失，或服务读完后确认摘要不符 | 仅此时按原摘要补传（`PUT`） | 报 `HTTP 404`，不补传。核对服务和摘要，请获授权的原件持有者补齐后再取 |
| 5xx：存储目标不是普通文件、存储权限不足或校验时读取失败 | 不补传该附件，本次不发单 | 请管理员排查存储，恢复后再取 |

`batch submit` 可能只报“附件传输失败”，不能据此认定缺件。确认查询或补传失败时，本次尚未发单，排障后可用原提交号和原请求重试。
若不确定是否已发单，先在原服务[查原号](batches.md#根据回执继续)，勿换号重投。

附件读取错误响应不含存储路径。报障时提供服务、附件摘要和可见的状态码。

## 按摘要取件

先在原服务上[查回执](batches.md#根据回执继续)，选中 `status: done` 的目标项，确认结果指向服务保存的文件。
用 `global-jr service fetch --config .local/service.yaml <SHA-256> <新文件路径>` 下载。
摘要是 64 位小写十六进制串，不能填批次号、上游单号或文件名。

例如，[下方附件示例](#授权本机附件)中的 `show` 直接返回 `src`，所以摘要在 `result.sha256`。沿用提交时的服务和提交号 `upload-1`，执行：

```powershell
$job = global-jr batch status --config .local/service.yaml upload-1 | ConvertFrom-Json
if ($job.id -ne 'upload-1' -or $job.items[0].status -ne 'done') { throw '先核对原单' }
$digest = $job.items[0].result.sha256
if ($digest -cnotmatch '^[a-f0-9]{64}$') { throw '缺少有效的文件摘要' }
global-jr service fetch --config .local/service.yaml $digest ./copy.png
```

目标目录须已存在且支持硬链接。客户端校验 SHA-256 通过后才创建目标文件。若目标已存在，换用新路径，原文件不会被覆盖。
命令成功退出后，核对返回的 `sha256`、`size`（字节数）和 `path`；本例的 `copy.png` 应与上传的 `a.png` 内容一致。

取件失败不要重投批次。遇到 404 或 5xx，按[附件响应](#判断是否需要补传)处理。
即使收到 HTTP 200，中途断流或下载内容摘要不符时，`service fetch` 仍会非零退出，不创建目标文件。检查连接和原摘要后重新下载。

## 授权本机附件

`batch submit` 对普通请求只检查外层，由服务按实际绑定展开和预检。指定 `--inputs` 或请求中出现 `$file`、`$library`、`$eagle` 键时，客户端先查询服务槽位。
只有展开后落在调用槽内的本地输入才需要读取授权。查询槽位不授予权限，普通数据里的同名字段仍是数据。

准备[托管附件](../../../inputs/docs/request-files.md#托管附件)中的 `jobs/request.yaml` 和有权上传的 `jobs/media/a.png`。按[本机示例](../../examples/count.md)为全新测试实例准备文件，先不启动。

在 `.local/show.mjs` 写 `export default ({src}) => src;`。
在 `.local/service.yaml` 的 `init.plugins` 下增加 `show: {module: ./show.mjs, slots: [/src]}`。再按本机示例启动服务并核对进程身份。

1. 核对服务、用途和整批展开后每个 `$file` 的来源。本例读取 `jobs/media/a.png`。基准目录不限制访问，尤其要核对绝对路径、`..` 和标准输入的实际内容。
   同一次提交中只有一处可读标准输入：请求用 `-` 时不能再从 stdin 读附件；用 `{$file: '-'}` 读附件时请求须来自文件。

2. 保存唯一提交号，确认授权后执行：

   ```powershell
   global-jr batch submit --config .local/service.yaml --id upload-1 --inputs jobs/request.yaml
   ```

   客户端先核对整批授权和输入，再读文件、计算摘要，把本地附件替换为 `{sha256, size}`。原请求文档和交接后的 JSON 正文各限 1 MiB。附件内容单独传输，可以更大。

   有本地附件时，客户端在按摘要查询缺件前复核改写后整批请求的[结构和展开预算](../../../dsl/docs/requests.md#文件格式)。例如，`variants` 改写成 `tasks` 后，正文即使不到 1 MiB 也可能嵌套过深。超限时不会上传本批附件。

3. 补传内容须与声明的摘要相符。客户端[查询并补齐缺件](#判断是否需要补传)后才提交请求。服务仍按实际绑定校验和授权，须[核对批次回执](batches.md#根据回执继续)确认受理。
   排队和执行使用服务保存的内容；客户端为 stdin 暂存的文件在补件结束、失败或取消后清理。

`--inputs` 只授权向所选服务补传文件。动作如需将文件发送给其他服务，须另行取得授权。

## 在多个任务中复用内容

确认目标服务已保存该文件、动作接受文件引用后，把已有的 `{sha256, size}` 放在 `defs.source`，各任务写 `{$ref: "#/defs/source"}`。只[传递引用值](../../../dsl/docs/requests.md#引用与合并)，不读本地文件，也不补件。

若 `defs.source` 存的是 `$file`，仍需授权读取本地文件。同批中指向同一路径的 `$file` 可复用摘要，不同路径的相同内容也只补一次。

## 从源码客户端补传

用 `client.submit(id, request, inputBase, { stdin })` 传入调用方的 `stdin` 对象（如 `{ open: () => process.stdin }`）。
读请求与补件须共用同一个对象。省略时不会自行读取宿主的标准输入。

`$library`、`$eagle` 另需[源码客户端](../../client.ts)的解析器。
受信程序用 `client.submit(id, request, inputBase, { library, eagle })` 提供所需回调。
回调接收 ID，核准后返回文件路径或其 Promise。省略 `inputBase` 时不读本地输入。

此签名只适用于源码客户端；随版 `request` 动作和 [Node 包的 `submit`](../../../runtime/README.md#中断与关闭) 都不提供本地补传。
