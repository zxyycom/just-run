# JR 对象存储插件

把本机原件或 JR 已保存的内容放入私有 R2。工作流交接有序的对象引用，实际发送前再出链。只有 `put` 和 `prepare` 会上传。

## 选择命令

在 JR 仓库根目录用 `global-jr use ./plugins/object-store` 构建并启用。需要支持直接参数绑定的 JR、Node.js 24.18+ 和 Bun（已验证 1.4.0）。用 `global-jr object --help` 查命令。用 `global-jr remove object-store` 移除绑定，远端对象和本地确认仍保留。

| 接在 `global-jr object` 后 | 输入与结果 |
| --- | --- |
| `put a.png b.csv` | 按相对路径准备当前文件，按需上传。JSON、YAML 也当原件处理。 |
| `check files.yaml` | 离线核对[原件清单](#原件清单)，返回输入数、不同内容数和去重后总字节。 |
| `prepare files.yaml` | 核对指定版本，按需上传并返回[回执](#回执与复查)。 |
| `resolve receipt.json` | 复查已有对象，更新本地确认，返回同格式回执。 |
| `url receipt.json` | 仅按对象引用[出链](#在使用时出链)。链接只交给受信管道。 |

所有命令默认用 `~/.config/jr-object-store/default.json`。加 `--profile work` 选择同目录的 `work.json`；加 `--env` 则只用执行端环境变量。两者互斥，配置不混用。工作流动作只读执行端环境变量。

**离线试用**：在安装包的资源目录（含 `files.yaml` 和 `example.txt`）执行下面两行，无需凭据。预期 `files: 1`、`distinct: 1`、`bytes: 5`。

```powershell
$env:OBJECT_STORE_ROOT = $PWD.Path
global-jr object check --env files.yaml
```

## 原件清单

清单和回执传文件名（相对调用目录）或 `-`（标准输入），每次一份 UTF-8 JSON 或 YAML，最多 512 KiB。CLI 清单只含数据。原件逐项选择一种来源，可以混排：

- `{path, sha256}`：相对 `OBJECT_STORE_ROOT` 的路径和产出时的摘要。
- `{sha256, size}`：JR 内容引用。执行端须显式绑定 `OBJECT_STORE_BLOBS`，按摘要文件名读取，核对摘要和字节数。只处理授权目录中的内容。

```yaml
files:
  - path: example.txt
    sha256: 2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824
```

Generate 动作的结果 `{files: [{sha256, size}]}` 可以直接交给 `check` 或 `prepare`。使用同机生成结果时，确认允许对外发布后，把 `OBJECT_STORE_BLOBS` 指向对应的 `JR_GENERATE_ROOT`。只有摘要而执行端读不到内容时，先在持有方准备原件。向 JR 补件和发布到 R2 是两项不同的授权。

## 回执与复查

`put`、`prepare` 和 `resolve` 返回同一格式：

- `objects` 保留输入顺序和重复位置。每项包含 `key`、`sha256`、`size` 和 `mediaType`。`keys` 仅是按序导出的对象键。
- `files` 按位置计数；`distinct` 和 `bytes` 按不同内容统计。`localHits` 为本地命中数，`confirmed` 为本次远端确认数，两者之和为 `distinct`。

`resolve` 和 `url` 接收完整回执或 `{objects: [...]}`。使用准备时的存储域，本地确认失效时只发 HEAD。对象缺失由持有原件的一方重新准备。需要按版本重试时保留原清单，`put` 会重新读取当前内容。

## 在其他 JR 项目中使用

要交付可组合的包，在插件源码目录用 `global-jr install --project .` 恢复依赖，再用 `global-jr pack ../object-store.tgz` 打包（pnpm 11.9.0、tar、Bun）。使用方在 `jr.yaml` 中声明：

```yaml
plugins:
  store: {package: '@just-run/object-store'}
exports:
  cli:
    storage: store#cli/object
```

在使用方目录执行 `global-jr add ../object-store.tgz --project .`，用 `jr storage --help` 核对命令，用 `global-jr plugin info prepare --alias store --kind action --project .` 查看动作。源码联调时将 `store` 的值换成插件清单的相对路径。

- `$store.check` 和 `$store.prepare` 接受原件清单。整个 `files` 或每个数组项都能由只读动作提供，例如 `run: {$store.check: {files: {$list: {}}}}`。
- 产出时才知道清单的插件声明 `callbacks: {/save: {}}`，使用方绑定 `save: {$store.prepare: {}}`，产出方执行 `await ctx.call(input.save, { files })`。
- `$store.resolve` 复查回执，也可用只读动作提供 `objects` 数组。
- 工作流保留对象引用。中断后可按原清单重试；本地确认不代表托管批次能自动接续。

## 在使用时出链

`url` 确认整批对象后，按输入顺序每行输出一个 15 分钟读链接。每次调用重新签发，同批相同内容共用链接。用受信管道接收并核对退出码，避免写入终端、日志或对话。

```powershell
$urls = @(global-jr object url --profile work receipt.json)
```

受信 Bun 发送端也可从源码 `access.ts` 或包内 `access.mjs`（同目录保留 `hit.sql`）导入 `readLinks`，调用 `await readLinks(receipt, signal)`，其中 `receipt` 是解析后的准备结果。

`readLinks` 仅读本机索引，整批有效才打开签名器。缺少确认时先执行 `$store.resolve`。自备签名器时，由发送端代码传入第三个参数 `open(target)`。链接留在发送进程内，JR 只接收业务结果。

需要对现有内容做部分匹配时，在受信发送进程导入同一模块的 `destination`、`storageProfile`、`identify`、`maxBytes` 和 `confirmedLinks`。

1. 用 `destination(storageProfile("default"))` 取得绑定，或用 `destination(process.env)` 读取执行端配置。
2. 对不超过 `maxBytes` 的每份原件用 `identify(buffer)` 取得摘要、长度和类型。
3. 调用 `await confirmedLinks(items, binding, signal, "hits")`，按摘要从返回的 Map 取链接。只签发本地有效命中，不查远端。未命中或失败时由调用方保留原件。

## 绑定存储与授权范围

上传前确认文件、外存、接收方及保留期限。变量均以 `OBJECT_STORE_` 开头。用户配置用完整变量名作键，值为字符串，凭据只填条目名。配置名限 1–64 位英文字母、数字、下划线或连字符。除 ROOT 和 BLOBS 外，用户配置各项必填。

| 变量后缀 | 值 |
| --- | --- |
| ROOT | 本机路径原件的受信绝对目录。用户配置省略时取调用目录；使用环境变量时须为路径原件显式设置。 |
| BLOBS | 仅内容引用需要。已授权的本机 JR 内容目录绝对路径，文件名为小写 SHA-256。 |
| ACCOUNT、BUCKET | R2 账户 ID 和私有桶名。服务端须返回对象的清理时间（`x-amz-expiration`）。 |
| PREFIX、SCOPE | 已配置生命周期的前缀（如 `reports/tmp`，无首尾斜杠）和授权域名（1–80 个英文字母、数字、下划线、点或连字符）。只在同一授权范围内复用。 |
| INDEX | 仓库外、仅当前用户可写的 SQLite 绝对路径，父目录须存在。 |
| CREDENTIAL | 本机 Bun 凭据服务 `jr-object-store` 下的条目名。条目包含 `endpoint`、`bucket`、`accessKeyId`、`secretAccessKey`，须匹配目标账户的默认 HTTPS R2 端点和桶。 |

## 文件处理与复用

每批 1–32 个非空普通文件，单个最多 10 MiB，去重后最多 64 MiB。执行端在受信且无并发路径替换的根目录内读取原件，整批版本核对成功后才访问存储。

键为 `前缀/授权域摘要/内容摘要`；账户、桶、前缀或授权域变化均隔离确认记录。文件名和调用方式不参与对象键计算。使用专用受信写入方：命中时只核对长度、类型和期限，不下载对象重新计算摘要。

上传保留全部字节。根据内容标记 PNG、JPEG、WebP、PDF、WAV、FLAC，其余使用 `application/octet-stream`。这只设置 `Content-Type`，文件是否适用于目标接口由调用方检查。

本地确认最多有效 1 小时，命中不续期，最迟在计划清理前 15 分 30 秒失效。提前删除对象或收回权限时，已有本地确认可能暂时与远端状态不符。

未命中先查询。仅在持有原件且远端明确缺失时条件创建，成功或并发冲突后复查。部分失败时保留已确认记录。
