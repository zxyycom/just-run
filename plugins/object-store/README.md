# JR 对象存储插件

持有原件的一方用 `put` 准备当前文件，或用 `prepare` 核对清单并存入私有 R2，把有序对象引用交给下游。下游可用引用复查对象，在实际发送时签发临时读链接。图片、文档和其他文件共用一份清单。

## 安装和调用

这是可选项目。需要支持直接参数绑定的 JR、Node.js 24.18+ 和 Bun（已验证 1.4.0）。在 JR 仓库根目录用 `global-jr use ./plugins/object-store` 构建并接入当前用户。用 `global-jr object --help` 核对命令，`global-jr remove object-store` 移除绑定，远端对象和本地确认仍保留。

只做离线预检时，设置 `OBJECT_STORE_ROOT`，按[文件清单](#文件清单)准备输入，执行 `global-jr object check files.json`。上传前先配置私有桶的自动清理规则、凭据和授权范围。

## 按路径准备当前文件

```powershell
global-jr object put a.png b.csv
```

`put` 接收 1–32 个相对路径，按内容去重并按需上传，返回与 `prepare` 相同的统计和有序引用。JSON、YAML 也作为原件处理。命令每次以实际读到的内容为准；需重放指定版本时用[文件清单](#文件清单)。

默认读取 `~/.config/jr-object-store/default.json`。用 `global-jr object put --profile work a.png` 选择同目录的 `work.json`。配置名限 1–64 位英文字母、数字、下划线或连字符。

配置文件用[存储绑定](#绑定存储与授权范围)的完整变量名作键，值为字符串。除 `OBJECT_STORE_ROOT` 外各项必填，凭据只填条目名。省略根目录时以当前目录为准。

## 文件清单

`check`、`prepare`、`url` 和工作流从环境变量读取绑定。单份清单（UTF-8 JSON 或 YAML，最多 512 KiB）相对于工作目录，也可传 `-` 从标准输入读取。各项 `path` 相对于 `OBJECT_STORE_ROOT`。产出时记录每个位置的 SHA-256，重跑时沿用原清单。

```json
{"files":[{"path":"reports/day.csv","sha256":"<产出时记录的 64 位十六进制摘要>"}]}
```

| 命令（接在 `global-jr object` 后） | 行为与结果 |
| --- | --- |
| `check files.json` | 离线核对原件，返回输入数 `files`、不同内容数 `distinct` 和去重后总字节 `bytes`。 |
| `prepare files.json` | 查重并按需上传，返回统计及有序 `objects`，重复位置保留。 |
| `url files.json` | 输入文件清单时按需上传；也接受 `put` 或 `prepare` 的完整结果，按引用出链只查询已有对象。 |

CLI 清单只传数据。需要动态取值时，在 JR 项目中绑定动作。

## 在其他 JR 项目中使用

在使用方按相对路径声明 `plugins: {store: ../object-store/jr.yaml}`，通过 `global-jr plugin info prepare --alias store --kind action --project .` 查看输入、结果和示例。按源码路径接入时保留完整 JR 检出及依赖。全局安装提供终端命令；项目在自己的清单中选择动作提供方。

- `$store.check` 离线核对原件；`$store.prepare` 读取并确认原件。两者的 `files` 可以是数组，也可以是返回数组的只读动作，例如 `run: {$store.prepare: {files: {$list: {}}}}`。
- 产出时才知道文件清单的插件声明回调 `callbacks: {/save: {}}`，调用方指定 `save: {$store.prepare: {}}`。产出方用 `await ctx.call(input.save, { files })` 交付清单。换存储方式时只换回调绑定。
- `$store.resolve` 接收 `prepare` 的结果或 `{objects: [...]}`，也可用只读动作提供 `objects` 数组。按当前授权域复查已有对象，缺少本地确认时只发 HEAD。对象不存在时由持有原件的一方重新准备。

`put`、`prepare` 和 `resolve` 返回同一格式：

- `objects` 保留输入顺序及重复位置。每项包含 `key`、`sha256`、`size` 和 `mediaType`。`keys` 仅为按序导出的键，复查需完整引用。
- `files` 按位置计数；`distinct` 和 `bytes` 按不同内容统计。`localHits` 为本地命中数，`confirmed` 为本次远端确认数，两者之和为 `distinct`。

## 在使用时出链

按引用出链时，环境变量须与准备时的存储域匹配。`url` 确认整批对象后，按输入顺序每行输出一个 15 分钟读链接。每次调用重新签发，同批相同内容共用链接。用受信管道接收，避免写入终端、日志或对话。

`$urls = @(global-jr object url receipt.json)` 从已保存的准备结果出链。使用前核对退出码。

受信 Bun 发送端也可从源码 `access.ts` 或发行包 `access.mjs` 导入 `readLinks`，调用 `await readLinks(receipt, signal)`，其中 `receipt` 是解析后的准备结果。

`readLinks` 仅读本机索引，整批有效才打开签名器。缺少确认时先执行 `$store.resolve`。自备签名器时，由发送端代码传入第三个参数 `open(target)`。链接留在发送进程内，JR 只接收业务结果。

需要对现有内容做部分匹配时，在受信发送进程导入同一模块的 `destination`、`storageProfile`、`identify`、`maxBytes` 和 `confirmedLinks`。保留整套构建资源，模块依赖同目录的查询文件。

1. 用 `destination(storageProfile("default"))` 取得绑定，或用 `destination(process.env)` 读取执行端配置。
2. 对不超过 `maxBytes` 的每份原件用 `identify(buffer)` 取得摘要、长度和类型。
3. 调用 `await confirmedLinks(items, binding, signal, "hits")`，按摘要从返回的 Map 取链接。只签发本地有效命中，不查远端。未命中或失败时由调用方保留原件。

## 绑定存储与授权范围

变量均以 `OBJECT_STORE_` 开头。工作流使用本机受信配置，使用前确认所选文件、外存、接收方及保留期限。

| 变量后缀 | 值 |
| --- | --- |
| ROOT | 受信本机绝对目录，文件清单只用其内相对路径。离线检查只需此项；按引用操作可省略。 |
| ACCOUNT、BUCKET | R2 账户 ID 和私有桶名。服务端须返回对象的清理时间（`x-amz-expiration`）。 |
| PREFIX、SCOPE | 已配置生命周期的前缀（如 `reports/tmp`，无首尾斜杠）和授权域名（1–80 个英文字母、数字、下划线、点或连字符）。只在同一授权范围内复用。 |
| INDEX | 仓库外、仅当前用户可写的 SQLite 绝对路径，父目录须存在。 |
| CREDENTIAL | 本机 Bun 凭据服务 `jr-object-store` 下的条目名。条目包含 `endpoint`、`bucket`、`accessKeyId`、`secretAccessKey`，须匹配目标账户的默认 HTTPS R2 端点和桶。 |

## 文件处理与复用

每批 1–32 个非空普通文件，单个最多 10 MiB，去重后最多 64 MiB。执行端在受信且无并发路径替换的根目录内读取原件，整批版本核对成功后才访问存储。

键为 `前缀/授权域摘要/内容摘要`；账户、桶、前缀或授权域变化均隔离确认记录。文件名和调用方式不参与对象键计算。使用专用受信写入方：命中时只核对长度、类型和期限，不下载对象重新计算摘要。

上传保留全部字节。根据内容标记 PNG、JPEG、WebP、PDF、WAV、FLAC，其余使用 `application/octet-stream`。这只设置 `Content-Type`，文件是否适用于目标接口由调用方检查。

本地确认最多有效 1 小时，命中不续期，最迟在计划清理前 15 分 30 秒失效。提前删除对象或收回权限时，已有本地确认可能暂时与远端状态不符。

未命中先查询。仅在持有原件且远端明确缺失时条件创建，成功或并发冲突后复查。部分失败时保留已确认记录。按版本重试用原清单；再次执行 `put` 会重新读取当前内容。
