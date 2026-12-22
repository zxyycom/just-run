# JR 对象存储插件

将本机文件或 JR 附件按原始字节存入私有 Cloudflare R2，按内容复用。立即交付用 `object share` 或[受信 Node 发送端](integration.md#在受信-node-进程内出链)。要延后发送或跨任务传递，先保存[对象回执](#使用回执)，发送时再出链。

## 选择命令

以下命令接在 `global-jr object` 后。`share`、`put` 和 `prepare` 可能上传；先确认允许把原件交给目标存储，出链前另行确认接收方。

| 命令 | 用途 | 返回 |
| --- | --- | --- |
| `share a.png b.csv` | 按相对路径分享一个或多个当前文件 | 临时读链接 |
| `share --manifest files.yaml` | 按一份[原件清单](#指定原件版本)分享，用 `-` 读标准输入 | 临时读链接 |
| `check files.yaml` | 离线核对原件清单 | 文件数、不同内容数、去重后字节数 |
| `put a.png b.csv` | 按相对路径准备当前文件 | 对象回执 |
| `prepare files.yaml` | 核对清单，按需上传 | 对象回执 |
| `resolve receipt.json` | 复查已有对象，缺失时不补传 | 对象回执 |
| `url receipt.json` | 复查回执并出链，缺失时不补传 | 临时读链接 |

`share` 和 `url` 在整批确认后按输入顺序每行输出一个链接，同批重复内容只签一次。链接有效期 15 分钟，持有者即可读取。只用受信管道接收，直接输出到终端会被拒绝。不要把链接写入日志或 JR 结果。

例如，完成[存储配置](#选择存储配置)后，在 PowerShell 中接收两份原件的链接，检查退出码再交付：

```powershell
$urls = @(global-jr object share --profile work a.png b.csv)
if ($LASTEXITCODE) { throw '出链失败' }
```

## 启用与离线试用

插件不随 JR 默认发行。运行需要 Node.js 24.18+。**只有构建和打包需要 Bun**，安装现成的[插件包](integration.md#接入插件包)和执行命令都不需要。

要从源码全局启用，在已恢复依赖的 JR 源码仓根目录运行 `global-jr use ./plugins/object-store`，再用 `global-jr object --help` 核对入口。在新 PowerShell 会话中，用 `global-jr project info object-store` 查 `directory`，进入该目录执行：

```powershell
$env:OBJECT_STORE_ROOT = $PWD.Path
global-jr object check --env files.yaml
```

随包的 [files.yaml](files.yaml) 指向构建时生成的 `example.txt`。预期 `files: 1`、`distinct: 1`、`bytes: 5`，无需配置 R2。移除全局绑定用 `global-jr remove object-store`，远端对象和本地确认仍保留。

## 指定原件版本

`share` 不加 `--manifest` 时和 `put` 一样，所有路径都指向原件，JSON、YAML 文件也不例外。清单和回执则传一个文件名（相对调用目录）或 `-`（标准输入），限单份 UTF-8 JSON 或 YAML，最多 512 KiB。

原件清单只含 `files` 数组，每项用以下一种对象，可以混排：

- `{path}`：读取 `OBJECT_STORE_ROOT` 下相对路径的当前内容。
- `{path, sha256}`：指定产出时的 SHA-256，防止重试时误传同名新文件。
- `{sha256, size}`：[JR 附件引用](integration.md#传递原件和引用)。按小写摘要文件名从显式绑定的 `OBJECT_STORE_BLOBS` 取件，核对摘要和字节数。

每批 1–32 个非空普通文件，单个最多 10 MiB，去重后最多 64 MiB。使用受信、无并发路径替换的目录。`check` 分块读取。`share`、`put` 和 `prepare` 先逐项核对整批原件，再查本地确认或访问 R2。上传使用核对过的字节，按内容标记 PNG、JPEG、WebP、PDF、WAV、FLAC，其他类型用 `application/octet-stream`。

## 使用回执

`put`、`prepare`、`resolve` 返回同一格式。复查和出链传完整回执或 `{objects: [...]}`，沿用原存储配置，无需原件。

- `objects` 保留顺序和重复位置，每项含 `key`、`sha256`、`size`、`mediaType`。`keys` 只是按序导出的键，不能单独用来出链。
- `files` 记录位置数，`distinct` 和 `bytes` 按不同内容统计。本地命中数 `localHits` 与本次远端确认数 `confirmed` 之和为 `distinct`。

例如，在 PowerShell 中先保存回执，到发送时再取链接：

```powershell
$receipt = global-jr object prepare --profile work files.yaml
if ($LASTEXITCODE) { throw '准备失败' }
$urls = @($receipt | global-jr object url --profile work -)
if ($LASTEXITCODE) { throw '出链失败' }
```

## 选择存储配置

**目标和本机路径**：CLI 默认读 `~/.config/jr-object-store/default.json`。`--profile work` 选同目录的 `work.json`；`--env` 改读执行端环境变量。两项互斥，文件中省略的路径不会从环境补齐。[JR 动作](integration.md#传递原件和引用)只读执行端环境变量。

**凭据**：CLI 和 JR 动作联网或签名时，只读执行环境中的 `OBJECT_STORE_ACCESS_KEY_ID` 和 `OBJECT_STORE_SECRET_ACCESS_KEY`，使用 `--profile` 也一样。[Node 调用方](integration.md#在受信-node-进程内出链)也可直接传入两项凭据。不要把密钥写进配置文件、命令参数、JR 请求或日志。

`check` 无需凭据。`put`、`prepare`、`resolve` 全部命中本地确认时也无需凭据；`share` 和 `url` 即使命中也要签名。

**升级到 0.8.0**：插件不再访问钥匙串。移除旧配置中的 `OBJECT_STORE_CREDENTIAL`，改由执行环境提供上述两个变量。

配置名限 1–64 位英文字母、数字、下划线或连字符。以下是 `work.json` 示例，按执行端实际授权替换。配置文件中仅 `ROOT` 和 `BLOBS` 可省略。

```json
{
  "OBJECT_STORE_ACCOUNT": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "OBJECT_STORE_BUCKET": "private-reports",
  "OBJECT_STORE_PREFIX": "reports/tmp",
  "OBJECT_STORE_SCOPE": "team-a",
  "OBJECT_STORE_INDEX": "/srv/reports/confirm.sqlite",
  "OBJECT_STORE_ROOT": "/srv/reports/out",
  "OBJECT_STORE_BLOBS": "/srv/jr/blobs"
}
```

| 变量后缀 | 设置 |
| --- | --- |
| ROOT | 本机原件的受信绝对目录。配置文件省略时取调用目录；环境变量模式读取路径原件时须显式设置。 |
| BLOBS | 仅附件引用需要。已授权的本机 JR 内容目录绝对路径。 |
| ACCOUNT、BUCKET | R2 账户 ID（32 位小写十六进制）和私有桶名。对所用前缀配置清理规则，确保 HEAD 返回 `x-amz-expiration`。 |
| PREFIX | 键前缀，最长 128 个字符。用 `/` 分隔非空段，每段只含英文字母、数字、下划线或连字符。 |
| SCOPE | 授权域标识，1–80 个英文字母、数字、下划线、点或连字符。 |
| INDEX | 仓库外、仅当前用户可写的 SQLite 绝对路径，父目录须存在。 |

## 复用与失败重试

对象键为 `前缀/授权域摘要/内容摘要`。账户、桶、前缀或授权域变化会隔离对象和确认记录。仅允许受信方写入：远端复查核对长度、类型和期限，不下载重算摘要。

本地确认最多有效 1 小时，命中不联网、不续期，最迟在计划清理前 15 分 30 秒失效。提前删除对象或撤销权限时，本地确认可能暂时与远端状态不同。

未命中先发 HEAD。只有持有原件且 HEAD 明确返回 404 时才用 `If-None-Match: *` 条件创建。写入成功且回包能证明清理期限充足时不再查询；缺少证明或发生并发冲突（412）时再发 HEAD 核实。

部分失败保留已确认记录，不交付部分链接。写入结果不明时不自动重发。对象缺失或需重试时，用带摘要的原清单重新 `prepare` 或 `share --manifest`；只传路径会重新读取当前版本。
