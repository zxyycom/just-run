# JR 对象存储插件

将本机文件或 JR 已保存的附件按原始字节存入私有 Cloudflare R2。工作流传递对象回执，发送端按需签发临时读链接。插件不随 JR 默认发行，可[单独接入插件包](integration.md#接入插件包)或从源码启用。

## 选择命令

以下命令接在 `global-jr object` 后。只有 `put` 和 `prepare` 会上传，执行前确认允许把这些文件交给目标存储和接收方。

| 命令 | 何时使用 | 返回 |
| --- | --- | --- |
| `put a.png b.csv` | 准备路径指向的当前文件，JSON、YAML 文件也按原件处理 | [回执](#使用回执) |
| `check files.yaml` | 离线核对[原件清单](#指定原件版本) | 文件数、不同内容数、去重后字节数 |
| `prepare files.yaml` | 只准备清单指定的版本 | 回执 |
| `resolve receipt.json` | 复查已有对象，在本地确认失效时查询 R2 | 回执 |
| `url receipt.json` | 复查整批对象后出链 | 每个位置一行读链接，限受信管道 |

## 启用与离线试用

准备 JR、Node.js 24.18+ 和 Bun。已恢复依赖的 JR 源码仓可在根目录运行 `global-jr use ./plugins/object-store`，在本机构建并全局启用。用 `global-jr object --help` 核对入口。

在新 PowerShell 会话中，用 `global-jr project info object-store` 查 `directory`，进入该目录执行：

```powershell
$env:OBJECT_STORE_ROOT = $PWD.Path
global-jr object check --env files.yaml
```

随包的 [files.yaml](files.yaml) 指向构建时生成的 `example.txt`。预期 `files: 1`、`distinct: 1`、`bytes: 5`，无需配置 R2。移除全局绑定用 `global-jr remove object-store`，远端对象和本地确认仍保留。

## 指定原件版本

清单和回执传文件名（相对调用目录）或 `-`（标准输入）。每次传一份 UTF-8 JSON 或 YAML 数据，最多 512 KiB。清单只含 `files` 数组，每项二选一，可以混排：

- `{path, sha256}`：相对 `OBJECT_STORE_ROOT` 的路径和产出时的 SHA-256。
- `{sha256, size}`：[JR 附件引用](integration.md#传递原件和引用)，`size` 为字节数。执行端须显式绑定 `OBJECT_STORE_BLOBS`，按小写摘要文件名取件。

每批 1–32 个非空普通文件，单个最多 10 MiB，去重后最多 64 MiB。使用受信、无并发路径替换的目录。执行端读取并核对整批原件后才访问存储。上传保留原始字节；按内容标记 PNG、JPEG、WebP、PDF、WAV、FLAC，其他类型用 `application/octet-stream`。

## 使用回执

`put`、`prepare`、`resolve` 返回同一格式。复查和出链传完整回执或 `{objects: [...]}`，沿用原存储配置。

- `objects` 保留顺序和重复位置，每项含 `key`、`sha256`、`size`、`mediaType`。`keys` 只是按序导出的键。
- `files` 记录位置数，`distinct` 和 `bytes` 按不同内容统计。本地命中数 `localHits` 与本次远端确认数 `confirmed` 之和为 `distinct`。

`url` 每次签发有效期 15 分钟的链接，同批重复位置共用链接。持有链接即可读取对象，只用受信进程接收并检查退出码，不把链接写进日志或 JR 回执：

```powershell
$urls = @(global-jr object url --profile work receipt.json)
if ($LASTEXITCODE) { throw '出链失败' }
```

## 选择存储配置

CLI 默认读 `~/.config/jr-object-store/default.json`。`--profile work` 选择同目录的 `work.json`；`--env` 只读执行端环境变量。二者互斥，配置来源互不补齐。工作流动作只读执行端环境变量。

配置名限 1–64 位英文字母、数字、下划线或连字符。以下是 `work.json` 示例，按执行端实际授权替换。配置文件中仅 `ROOT` 和 `BLOBS` 可省略；密钥只存本机凭据服务。

```json
{
  "OBJECT_STORE_ACCOUNT": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "OBJECT_STORE_BUCKET": "private-reports",
  "OBJECT_STORE_PREFIX": "reports/tmp",
  "OBJECT_STORE_SCOPE": "team-a",
  "OBJECT_STORE_INDEX": "/srv/reports/confirm.sqlite",
  "OBJECT_STORE_CREDENTIAL": "reports-r2",
  "OBJECT_STORE_ROOT": "/srv/reports/out",
  "OBJECT_STORE_BLOBS": "/srv/jr/blobs"
}
```

| 变量后缀 | 设置 |
| --- | --- |
| ROOT | 本机原件的受信绝对目录。配置文件省略时取调用目录；环境变量模式读取路径原件时须显式设置。 |
| BLOBS | 仅内容引用需要。已授权的本机 JR 内容目录绝对路径。 |
| ACCOUNT、BUCKET | R2 账户 ID（32 位小写十六进制）和私有桶名。对所用前缀配置清理规则，确保 HEAD 返回 `x-amz-expiration`。 |
| PREFIX、SCOPE | 键前缀（如 `reports/tmp`，无首尾斜杠）和授权域标识（1–80 个英文字母、数字、下划线、点或连字符）。 |
| INDEX | 仓库外、仅当前用户可写的 SQLite 绝对路径，父目录须存在。 |
| CREDENTIAL | 只填 Bun 本机凭据服务 `jr-object-store` 下的条目名。条目为含 `endpoint`、`bucket`、`accessKeyId`、`secretAccessKey` 的 JSON；端点须为 `https://<账户 ID>.r2.cloudflarestorage.com`，桶名须匹配。 |

## 复用与失败重试

对象键为 `前缀/授权域摘要/内容摘要`。账户、桶、前缀或授权域变化会隔离对象和确认记录。仅允许受信方写入：远端复查核对长度、类型和期限，不下载重算摘要。

本地确认最多有效 1 小时，命中不续期，最迟在计划清理前 15 分 30 秒失效。提前删除对象或撤销权限时，本地确认可能暂时与远端状态不同。

本地未命中先发 HEAD。只有持有原件且远端明确返回 404 时才条件创建，成功或并发冲突后再次查询。部分失败保留已确认记录。对象缺失或写入结果不明时，用原清单重新 `prepare`；`put` 会重新读取当前文件。
