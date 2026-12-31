# 用私有 Cloudflare R2 分享和取回文件

立即分享用 `object share`。以后还要出链或[取回原件](#取回单件)，用 `object put` 或 `object prepare` 上传并保存[对象回执](#使用回执)。程序接入见 [Node 客户端](docs/integration.md#在受信-node-进程内出链)和 [JR 动作](docs/integration.md#传递原件和引用)。

## 选择命令

以下命令接在 `global-jr object` 后。首次使用先[离线试用](#启用与离线试用)，再[配置存储](#选择存储配置)。

| 已有输入 | 立即取链接 | 取得对象回执 |
| --- | --- | --- |
| 一个或多个当前文件 | `share a.png b.csv` | `put a.png b.csv` |
| [原件清单](#指定原件版本) | `share --manifest files.yaml` | `prepare files.yaml` |
| 同一存储配置下的回执 | `url receipt.json` | `resolve receipt.json` |

离线核对原件用 `check files.yaml`。`share`、`put` 和 `prepare` 可能上传原件，须先取得外传授权；`url` 和 `resolve` 复用本地确认或查询已有对象，缺失时不补传。

`share` 和 `url` 在整批确认后按输入顺序每行输出一个链接，重复内容共用链接。链接持有者即可读取。命令拒绝直接输出到终端；请核准接收方，用受信管道交付，不把链接写入命令参数、日志、回执或 JR 结果。

例如，在 PowerShell 中用 `work` 配置分享两个文件，检查退出码后再交付 `$urls`：

```powershell
$urls = @(global-jr object share --profile work --ttl 2h a.png b.csv)
if ($LASTEXITCODE) { throw '出链失败' }
```

`share` 和 `url` 都可用 `--ttl` 指定本次授权时长，例如 `5m` 或 `2h`。省略时使用[配置的默认值](#配置限额和链接时长)，初始为 15 分钟。时长超限或已知对象寿命不足时整批报错，不会缩短后交付。

## 取回单件

用原存储目标和当前有效的读凭据取回文件。例如，已将 `global-jr object put --profile work report.pdf` 的成功输出保存为 `receipt.json`，移走原件后仍可执行：

```sh
global-jr object fetch --profile work receipt.json ./copy.pdf
```

- **回执**：传文件路径或 `-`（标准输入）。从多件回执选取时，传只含所选项的 `{objects: [...]}`，省去整批统计。
- **目标**：指定本机新文件，相对路径从调用目录解析，与 `root` 无关。选择受信、已存在且支持硬链接的父目录。
- **结果**：同目录临时写入，核对长度和 SHA-256 后交付，返回 `{path, size, sha256}`，其中 `path` 是绝对路径。即使下载中途有人创建目标也不会覆盖。若提示已交付但清理失败，先检查目标和同目录的临时文件。

插件按当前存储目标和[限额](#配置限额和链接时长)核对回执，直接发 GET，不补传、不对外出链。配置仍需填写 `index`，取回时无需已有索引或上传目录。

## 启用与离线试用

插件需单独接入，运行需要 Node.js 24.18+。按手里的文件选择入口：

- **JR 发行附件**：只用[全参数客户端](docs/integration.md#在受信-node-进程内出链)时，按[取件指南](https://github.com/zxyycom/just-run/blob/main/docs/composition/node-modules.md)安装 `@just-run/object-store-access`，从包根导入。它不提供命令、动作或默认客户端。
- **完整插件包**：准备 JR、pnpm 11.9.0 和 tar。用 `global-jr add ./object-store.tgz` 全局接入，或[只在项目中挂载](docs/integration.md#接入插件包)。
- **单选 Node 模块包**：按公开的子路径导入[全参数客户端](docs/integration.md#在受信-node-进程内出链)或[默认客户端](docs/integration.md#默认-node-入口)，无需挂载命令。
- **JR 源码**：准备 JR 和 Bun，在已恢复依赖的仓库根目录用 `global-jr use ./plugins/extensions/object-store` 构建并全局启用。
- **独立构建目录**：保留目录布局，直接用 `node ./object.mjs` 代替 `global-jr object`。

全局接入后用 `global-jr object --help` 核对入口，用 `global-jr deps object-store` 查 `directory`。

进入该目录，将 `OBJECT_STORE_ROOT` 设为当前目录的绝对路径，运行 `global-jr object check --env files.yaml`。

独立构建目录中同样设置变量，运行 `node ./object.mjs check --env files.yaml`。

随附的 [files.yaml](files.yaml) 指向 `example.txt`，预期 `{files: 1, distinct: 1, bytes: 5}`，无需配置 R2。移除全局绑定用 `global-jr remove object-store`，远端对象和本地确认仍保留。

## 指定原件版本

`put` 和不带 `--manifest` 的 `share` 把所有路径都当作原件，包括 JSON 和 YAML 文件。清单和回执则传一个文件名（相对调用目录）或 `-`（标准输入），限单份 UTF-8 JSON 或 YAML，最多 512 KiB。

原件清单只含 `files` 数组，以下三种对象可以混排：

- `{path}`：读取 `root`（环境模式为 `OBJECT_STORE_ROOT`）下相对路径的当前内容。
- `{path, sha256}`：附上产出时的 SHA-256，防止重试时误传同名新文件。
- `{sha256, size}`：[JR 附件引用](docs/integration.md#传递原件和引用)。按小写摘要文件名从 `blobs`（环境模式为 `OBJECT_STORE_BLOBS`）取件，核对摘要和字节数。

每批至少一个非空普通文件。使用受信、无并发路径替换的目录。插件按[部署限额](#配置限额和链接时长)核对整批原件后才查确认记录或访问 R2，上传保留原始字节。按内容标记 PNG、JPEG、WebP、PDF、WAV、FLAC，其他类型用 `application/octet-stream`。

## 使用回执

`put`、`prepare` 和 `resolve` 返回同一格式。复查或出链时传完整回执或 `{objects: [...]}`，沿用原存储配置，无需原件。

例如，将 `global-jr object prepare --profile work files.yaml` 的成功输出保存为 `receipt.json`。发送时用受信管道接收 `global-jr object url --profile work receipt.json` 的输出。

- `objects` 保留顺序和重复位置，每项含 `key`、`sha256`、`size`、`mediaType`。仅有 `keys` 不能代替这些字段。回执不含原文件名、凭据或链接，也不授予读权限；只在需复查、出链或取回的调用方之间传递。
- `files` 记录位置数，`distinct` 和 `bytes` 按不同内容统计。本地命中数 `localHits` 与本次远端确认数 `confirmed` 之和为 `distinct`。

## 选择存储配置

CLI 和[默认 Node 入口](docs/integration.md#默认-node-入口)都从 JR Settings 读取存储目标与策略。CLI 加 `--env` 时改用[执行环境](#显式使用执行环境)。

### 填写存储目标

已接入 JR 时，用挂载名初始化用户层，在返回的 `file` 里填写目标。只在当前项目中挂载时，给设置命令加 `--in .`；改挂后用新名字代替 `object`。

```sh
global-jr settings init object --scope user
```

使用独立命令或默认 Node 客户端时，可直接创建用户层文件 `~/.config/jr/settings/@just-run/object-store/settings.yaml`。
命名配置 `work` 改用同目录下的 `profiles/work.yaml`。

使用命名配置时，初始化、检查和调用命令都加 `--profile work`。命名配置不继承未命名配置。省略时使用未命名配置，`default` 是其保留授权名。

**对象存储要求来源一致**。把所有显式字段（含路径、限额、时长和凭据引用）直接填在同一份受信的全局或用户配置里。目录层不参与。
内联动作或 `settings.jr/` 请求可能在来源检查前执行本地代码，其结果不能与静态凭据引用拼成一个存储目标。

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

### 授权读取凭据

在受信执行端的 `~/.config/jr/settings/.providers.yaml` 中授权读取 `credentials` 引用的 `work-r2`。以下绑定供未命名配置使用，`with` 填环境变量名，不填密钥：

```yaml
providers:
  work-r2:
    use: env
    with: {accessKeyId: OBJECT_STORE_ACCESS_KEY_ID, secretAccessKey: OBJECT_STORE_SECRET_ACCESS_KEY}
    allow:
      - {plugin: '@just-run/object-store', profile: default, field: credentials}
```

使用 `--profile work` 时，授权条目的 `profile` 也要对应 `work`。

`use: env` 只从环境变量读取凭据，目标和策略仍来自 Settings。受信 Node 调用方也可[注册自定义取值函数](docs/integration.md#自定义凭据来源)。

### 核对配置

全局接入后运行：

```sh
global-jr settings explain object
global-jr object check files.yaml
```

只在项目中挂载为 `storage` 时，改用 `global-jr settings explain storage --in .` 和 `jr storage check files.yaml`。独立命令用 `node ./object.mjs check files.yaml`。

先核对字段和来源，再用自己的原件清单离线检查路径与版本。上述检查不取钥，不能证明远端授权有效。`put`、`prepare` 和 `resolve` 在全批命中本地确认时也不取钥；出链须签名，取回须实际读取远端。

### 显式使用执行环境

CLI 的 `--env` 与 `--profile` 互斥。`--env` 和 [JR 动作](docs/integration.md#传递原件和引用)只读执行进程的 `OBJECT_STORE_` 变量。离线 `check` 只需绑定原件或附件目录，限额可沿用默认值。

联网或签名时从 `OBJECT_STORE_ACCESS_KEY_ID`、`OBJECT_STORE_SECRET_ACCESS_KEY` 成对取钥。密钥留在受信执行端，不写入设置、命令参数、JR 请求或日志。

| JR Settings | `OBJECT_STORE_` 后缀 | 含义 |
| --- | --- | --- |
| `account`、`bucket` | `ACCOUNT`、`BUCKET` | R2 账户 ID（32 位小写十六进制）和私有桶名。 |
| `prefix` | `PREFIX` | 键前缀，最长 128 个字符。用 `/` 分隔非空段，每段只含英文字母、数字、下划线或连字符。 |
| `scope` | `SCOPE` | 授权域标识，1–80 个英文字母、数字、下划线、点或连字符。 |
| `index` | `INDEX` | 确认索引用的本机 SQLite 绝对路径。选仓库外、仅执行用户可写的位置；读写索引时父目录须存在。 |
| `root` | `ROOT` | 受信原件目录的绝对路径。设置中省略时取调用目录；环境模式读取路径原件时须显式设置。 |
| `blobs` | `BLOBS` | 仅附件引用需要。显式绑定已授权的本机 JR 内容目录绝对路径。 |

### 配置限额和链接时长

部署方设置三个正安全整数限额，对原件和回执（含取回）同样生效。请求可选择链接时长，不能提额。JR 请求和托管附件的上限独立计算。使用环境变量时给第二列加 `OBJECT_STORE_` 前缀，限额填十进制整数。

| JR Settings | 环境变量后缀 | 含义和默认值 |
| --- | --- | --- |
| `maxBytes` | `MAX_BYTES` | 单件最多 10485760 字节（10 MiB） |
| `maxFiles` | `MAX_FILES` | 每批最多 32 个位置，含重复项 |
| `maxBatchBytes` | `MAX_BATCH_BYTES` | 按摘要去重后最多 67108864 字节（64 MiB） |
| `defaultTTL` | `DEFAULT_TTL` | 省略 `--ttl` 时的时长，默认 `15m`，须不超过 `maxTTL` |
| `maxTTL` | `MAX_TTL` | 单次授权上限，默认 `1d`，可调至 [R2 签名上限](https://developers.cloudflare.com/r2/api/s3/presigned-urls/) `7d` |

时长用正整数加 `s`、`m`、`h` 或 `d`。例如，允许每件 128 MiB、每批 64 个位置、去重后 192 MiB，并把默认时长改成半小时：

```yaml
maxBytes: 134217728
maxFiles: 64
maxBatchBytes: 201326592
defaultTTL: 30m
```

### 提高限额前核对资源

- **内存与临时盘**：`check` 只读原件。准备上传时，每批保留最多 8 MiB 内存快照，按需使用 1 MiB 读缓冲，其余快照写入系统临时目录，逻辑大小不超过 `maxBatchBytes`。确认该目录获准存放原件，并为进程、网络缓冲、文件系统和并行批次留出余量。
- **传输**：最多两路并发，只发送已核验的快照。每个待上传对象使用一次条件 PUT，受 [R2 单次上传限制](https://developers.cloudflare.com/r2/platform/limits/)约束。
- **时间**：准备、复查、出链或取回每次调用有 60 秒的批次预算。`share` 的原件核验、上传和签名共享这段时间。

## 复用与失败重试

对象键为 `前缀/授权域摘要/内容摘要`。账户、桶、前缀或授权域变化会隔离对象和确认记录。仅允许受信方写入：远端复查核对长度、类型和期限，不下载重算摘要。

本地确认最多有效 1 小时，命中不联网、不续期。签名前后均检查确认有效性。有清理日期时，剩余时间须覆盖本次授权时长、30 秒余量及保守的时钟修正。余量不足可改用较短时长。

远端未提供清理日期时可凭有效确认出链，日期格式错误或时钟异常则报错。链接不延长对象寿命，提前删件或撤权仍可能使链接失效。

未命中先发 HEAD。仅在持有原件且 HEAD 返回 404 时才用 `If-None-Match: *` 条件创建。写入成功但缺少清理期限证明，或发生并发冲突（412）时，再发 HEAD 核实。

整批失败时保留已确认记录，不交付部分链接。复查超时可用原回执重试 `resolve`。对象缺失或写入结果不明时，用带摘要的原清单重新 `prepare` 或 `share --manifest`。插件不会自动重发写入；只传路径会重新读取当前版本。
