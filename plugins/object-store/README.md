# 用私有 Cloudflare R2 分享文件

用 `object share` 将本机文件或 JR 附件按需上传，取得临时读链接。要延后发送或跨任务传递，先保存[对象回执](#使用回执)。程序接入见 [Node 发送端](integration.md#在受信-node-进程内出链)和 [JR 动作](integration.md#传递原件和引用)。

## 选择命令

以下命令接在 `global-jr object` 后。首次使用先[离线试用](#启用与离线试用)，再[配置存储](#选择存储配置)。

| 已有输入 | 立即取链接 | 取得对象回执 |
| --- | --- | --- |
| 一个或多个当前文件 | `share a.png b.csv` | `put a.png b.csv` |
| [原件清单](#指定原件版本) | `share --manifest files.yaml` | `prepare files.yaml` |
| 同一存储配置下的回执 | `url receipt.json` | `resolve receipt.json` |

`share`、`put` 和 `prepare` 可能上传原件，须先取得外传授权。`url` 和 `resolve` 只复查已有对象，缺失时不补传。只想离线核对原件，用 `check files.yaml`。

链接有效期 15 分钟，持有者即可读取。先核准接收方，只用受信管道接收，不写入日志或 JR 结果。`share` 和 `url` 拒绝直接输出到终端；整批确认后按输入顺序每行输出一个链接，重复内容共用链接。

例如，在 PowerShell 中用 `work` 配置分享两个文件，检查退出码后再交付 `$urls`：

```powershell
$urls = @(global-jr object share --profile work a.png b.csv)
if ($LASTEXITCODE) { throw '出链失败' }
```

## 启用与离线试用

插件需单独接入，运行需要 Node.js 24.18+。按手里的文件选择入口：

- **插件包**：准备 JR、pnpm 11.9.0 和 tar。用 `global-jr add ./object-store.tgz` 全局接入，或[只在项目中挂载](integration.md#接入插件包)。
- **JR 源码**：准备 JR 和 Bun，在已恢复依赖的仓库根目录用 `global-jr use ./plugins/object-store` 构建并全局启用。
- **独立构建目录**：保留目录布局，直接用 `node ./object.mjs` 代替 `global-jr object`。

全局接入后用 `global-jr object --help` 核对入口，用 `global-jr project info object-store` 查 `directory`。进入该目录，将 `OBJECT_STORE_ROOT` 设为当前目录的绝对路径，运行 `global-jr object check --env files.yaml`。独立构建目录中同样设置变量，运行 `node ./object.mjs check --env files.yaml`。

随附的 [files.yaml](files.yaml) 指向 `example.txt`，预期 `{files: 1, distinct: 1, bytes: 5}`，无需配置 R2。移除全局绑定用 `global-jr remove object-store`，远端对象和本地确认仍保留。

## 指定原件版本

`put` 和不带 `--manifest` 的 `share` 把所有路径都当作原件，包括 JSON 和 YAML 文件。清单和回执则传一个文件名（相对调用目录）或 `-`（标准输入），限单份 UTF-8 JSON 或 YAML，最多 512 KiB。

原件清单只含 `files` 数组，以下三种对象可以混排：

- `{path}`：读取 `root`（环境模式为 `OBJECT_STORE_ROOT`）下相对路径的当前内容。
- `{path, sha256}`：附上产出时的 SHA-256，防止重试时误传同名新文件。
- `{sha256, size}`：[JR 附件引用](integration.md#传递原件和引用)。按小写摘要文件名从 `blobs`（环境模式为 `OBJECT_STORE_BLOBS`）取件，核对摘要和字节数。

每批 1–32 个非空普通文件，单个最多 10 MiB，去重后最多 64 MiB。使用受信、无并发路径替换的目录。插件核对整批原件后才查确认记录或访问 R2，上传保留原始字节。按内容标记 PNG、JPEG、WebP、PDF、WAV、FLAC，其他类型用 `application/octet-stream`。

## 使用回执

`put`、`prepare` 和 `resolve` 返回同一格式。复查或出链时传完整回执或 `{objects: [...]}`，沿用原存储配置，无需原件。例如，将 `global-jr object prepare --profile work files.yaml` 的成功输出保存为 `receipt.json`，发送时用受信管道接收 `global-jr object url --profile work receipt.json` 的输出。

- `objects` 保留顺序和重复位置，每项含 `key`、`sha256`、`size`、`mediaType`。仅有 `keys` 不能复查或出链。
- `files` 记录位置数，`distinct` 和 `bytes` 按不同内容统计。本地命中数 `localHits` 与本次远端确认数 `confirmed` 之和为 `distinct`。

## 选择存储配置

CLI 和[默认 Node 入口](integration.md#默认-node-入口)只从 JR Settings 读取默认配置。先用挂载名初始化用户层，再在返回的 `file` 里填写目标。只在当前项目中挂载时，给设置命令加 `--project .`；改挂后用新名字代替 `object`。

```sh
global-jr settings init object --scope user
```

要用独立配置，初始化、检查和调用时都加 `--profile work`。省略时使用未命名配置，授权名为 `default`，不能再用作命名配置。目标、路径和凭据引用必须来自同一个 `global` 或 `user` 层，调用目录中的设置不参与。

例如在受信用户层填写（账户、路径均为示例）：

```yaml
account: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
bucket: private-reports
prefix: reports/tmp
scope: team-a
index: /srv/reports/confirm.sqlite
root: /srv/reports/out
credentials: {from: work-r2}
```

受信执行端还须在用户目录 `~/.config/jr/settings/.providers.yaml` 授权取钥。以下绑定供未命名配置使用，`with` 填环境变量名，不填密钥：

```yaml
providers:
  work-r2:
    use: env
    with: {accessKeyId: OBJECT_STORE_ACCESS_KEY_ID, secretAccessKey: OBJECT_STORE_SECRET_ACCESS_KEY}
    allow:
      - {plugin: '@just-run/object-store', profile: default, field: credentials}
```

使用 `--profile work` 时，授权条目的 `profile` 也要对应 `work`。CLI 和默认 Node 均支持内置 `env`。受信 Node 调用方还可以[注册自定义取值函数](integration.md#自定义凭据来源)。

### 核对配置

```sh
global-jr settings explain object
global-jr object check files.yaml
```

先核对字段和来源，再用自己的原件清单离线检查路径与版本。两条命令都不取钥，不能证明远端授权有效。准备和复查全部命中本地确认时也不取钥，出链仍须签名。

从旧 JSON 迁移时，用下表把 `OBJECT_STORE_` 字段换成对应的设置名，再按上例补上 `credentials` 引用与授权。原默认配置不带 `--profile`，命名配置沿用原名。插件不读取或改写旧文件。

### 显式使用执行环境

CLI 的 `--env` 与 `--profile` 互斥。`--env` 和 [JR 动作](integration.md#传递原件和引用)只用执行环境；联网或签名时从 `OBJECT_STORE_ACCESS_KEY_ID`、`OBJECT_STORE_SECRET_ACCESS_KEY` 取钥。不要把密钥写进设置、命令参数、JR 请求或日志。

| JR Settings | `OBJECT_STORE_` 后缀 | 含义 |
| --- | --- | --- |
| `account`、`bucket` | `ACCOUNT`、`BUCKET` | R2 账户 ID（32 位小写十六进制）和私有桶名。对所用前缀配置清理规则，确保 HEAD 返回 `x-amz-expiration`。 |
| `prefix` | `PREFIX` | 键前缀，最长 128 个字符。用 `/` 分隔非空段，每段只含英文字母、数字、下划线或连字符。 |
| `scope` | `SCOPE` | 授权域标识，1–80 个英文字母、数字、下划线、点或连字符。 |
| `index` | `INDEX` | 仓库外、仅当前用户可写的 SQLite 绝对路径，父目录须存在。 |
| `root` | `ROOT` | 受信原件目录的绝对路径。设置中省略时取调用目录；环境模式读取路径原件时须显式设置。 |
| `blobs` | `BLOBS` | 仅附件引用需要。显式绑定已授权的本机 JR 内容目录绝对路径。 |

## 复用与失败重试

对象键为 `前缀/授权域摘要/内容摘要`。账户、桶、前缀或授权域变化会隔离对象和确认记录。仅允许受信方写入：远端复查核对长度、类型和期限，不下载重算摘要。

本地确认最多有效 1 小时，命中不联网、不续期，最迟在计划清理前 15 分 30 秒失效。提前删除对象或撤销权限时，本地确认可能暂时与远端状态不同。

未命中先发 HEAD。仅在持有原件且 HEAD 返回 404 时才用 `If-None-Match: *` 条件创建。写入成功但缺少清理期限证明，或发生并发冲突（412）时，再发 HEAD 核实。

整批失败时保留已确认记录，不交付部分链接。复查超时可用原回执重试 `resolve`。对象缺失或写入结果不明时，用带摘要的原清单重新 `prepare` 或 `share --manifest`。插件不会自动重发写入；只传路径会重新读取当前版本。
