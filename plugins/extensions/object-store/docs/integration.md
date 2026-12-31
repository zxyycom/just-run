# 在 Node 或 JR 中核验文件、接入私有 R2

使用 Node.js 24.18+。按需要交付的结果选入口：

- **单件或临时链接**：在受信 Node 进程中用[全参数客户端](#在受信-node-进程内出链)或[默认客户端](#默认-node-入口)。
- **整批统计或对象回执**：在 JR 项目[接入插件包](#接入插件包)，[用动作处理原件](#传递原件和引用)。
- **只核对 JR 服务保存的内容**：[只托管附件核验](#只托管附件核验)，无需配置 R2。

## 在受信 Node 进程内出链

用[发行附件](../README.md#启用与离线试用)时，从 `@just-run/object-store-access` 导入。它含类型声明和索引 SQL，不依赖 Settings。完整插件或单选全参数模块仍按下例的子路径导入。
也可相对导入构建目录中的 `access.mjs`，保留同级的 `index/` 及其中的 SQL 文件。运行时无需 JR 或 Bun。

先确认允许上传原件并核准接收方。将示例目标和路径换成[实际配置](../README.md#选择存储配置)，由调用方提供凭据和发送函数 `send`。`send` 只向核准的接收方交付链接，不把链接写入日志、回执或 JR 结果。

```js
import { createObjectStore } from "@just-run/object-store/access.mjs";

export async function sendReport({ accessKeyId, secretAccessKey }, send, signal) {
  const store = createObjectStore({
    account: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", bucket: "private-reports",
    prefix: "reports/tmp", scope: "team-a", index: "/srv/reports/confirm.sqlite",
    root: "/srv/reports/out", accessKeyId, secretAccessKey,
  });
  const url = await store.share("report.pdf", { ttl: "2h", signal });
  await send(url);
}
```

- **目标和路径**：`createObjectStore` 只看参数，不加载 Settings。`root` 默认创建客户端时的工作目录，读取附件须另传 `blobs` 绝对目录。
- **凭据**：`accessKeyId` 与 `secretAccessKey` 成对传入；都省略时才从[执行环境](../README.md#显式使用执行环境)取钥。
- **策略**：按[限额和链接时长](../README.md#配置限额和链接时长)表传同名字段，如 `maxBytes: 134217728`，省略时用内置默认值。

全参数和默认入口都返回以下单件客户端：

| 调用 | 结果 |
| --- | --- |
| `await store.share(file, { ttl, signal })` | 核对原件，按需上传，返回一个 URL 字符串 |
| `await store.prepare(file, signal)` | 核对原件，按需上传，返回含一个 `objects` 项的回执 |
| `await store.url(receipt, { ttl, signal })` | 复用或更新确认并签发一个 URL，无需原件 |
| `await store.fetch(receipt, "./copy.pdf", signal)` | 用存储读权限[取回单件](../README.md#取回单件)，返回 `{path, size, sha256}`。相对输出路径以调用时进程工作目录为准 |

`file` 可以是相对于 `root` 的路径字符串，或[原件清单](../README.md#指定原件版本)中的一项。`receipt` 是单件回执或仅含一个引用的 `{objects: [...]}`，不直接传 `objects[0]`。

所有方法的 `signal`（`AbortSignal`）均可省略。出链时可省略整个选项对象，或只传 `AbortSignal`；未指定 `ttl` 时使用 `defaultTTL`。

### 仅凭本地确认批量出链

从所选全参数入口导入以下函数。出链须传 `AbortSignal`，只查本机索引，默认从执行环境取签名凭据。

- `await readLinks(receipt, signal)` 从 `process.env` 读取存储配置，按回执顺序返回链接数组。缺少确认时，交给执行端用 [`resolve`](../README.md#选择命令) 复查。
- `await confirmedLinks(items, binding, signal, "hits")` 只返回命中项，Map 以摘要为键。
  `items` 由各原件的 `identify(buffer)` 结果（`sha256`、`size`、`mediaType`）组成，`binding` 取自 [`destination(env)`](../README.md#显式使用执行环境)。

`readLinks` 从执行环境读取限额和默认时长；`confirmedLinks` 使用传入绑定中的策略，绑定未提供策略时用内置默认值。导出的 `maxBytes` 也只表示内置默认值。

自备签名器时，在上述参数后追加 `open(target)`，返回带 `sign(sha256, ttlSeconds)` 方法的对象或相应的 Promise；签名器须按传入的秒数签发。

## 接入插件包

准备含根 `jr.yaml` 的完整插件包、JR、pnpm 11.9.0 和 tar。将 `object-store.tgz` 放在使用方项目的上一级目录。
在使用方的 `jr.yaml` 中把依赖命名为 `store`，把命令挂载为 `storage`：

```yaml
plugins:
  store: {package: '@just-run/object-store'}
exports:
  cli: {storage: 'store#cli/object'}
```

在使用方目录运行：

```sh
global-jr add ../object-store.tgz --in .
global-jr deps store --in .
jr storage --help
global-jr show prepare --from store --kind action --in .
```

核对 `deps` 的 `source` 为 `pnpm:@just-run/object-store`。保留压缩包供按锁恢复。
将 `OBJECT_STORE_ROOT` 设为返回的 `directory`，运行 `jr storage check --env "<directory>/files.yaml"`，对照[离线检查结果](../README.md#启用与离线试用)。

## 传递原件和引用

JR 动作从[执行端环境变量](../README.md#显式使用执行环境)读取配置。预览可核对固定的输入形状，是否落在生效的件数和字节上限内以执行为准。签发链接或写入本机文件由受信 CLI 或 Node 客户端完成。

在上面的使用方目录沿用 `OBJECT_STORE_ROOT`，将下列请求存为 `check.yaml`，运行 `global-jr run check.yaml`：

```yaml
defs:
  source: {path: example.txt}
run:
  $store.check:
    files: [{$ref: '#/defs/source'}, {$ref: '#/defs/source'}]
```

1. `$store.check` 离线核对同一原件的两个位置，预期首项 `result` 为 `{files: 2, distinct: 1, bytes: 5}`。
2. 获准外传并配置存储后，换成 `$store.prepare` 按需上传。保存首项 `result` 中的回执：`objects` 保留两个位置，只确认一个对象。
3. 用同一存储配置调用 `$store.resolve`，传 `put` 或 `prepare` 的完整回执或仅传 `{objects: [...]}`。复查无需原件，缺件时按[重试规则](../README.md#复用与失败重试)处理。
4. 要交付整批，从标准输入把回执（首项的 `result`，不是整份 JR 输出）交给同一存储目标下的 `jr storage url --env -`，用[受信管道](../README.md#选择命令)接收链接。

**替换原件**：`check` 和 `prepare` 都须获准读取原件。`defs.source` 可换为[指定版本](../README.md#指定原件版本)的路径或[附件引用](#只托管附件核验)。从其他动作取值时：

- 只读动作可提供整个 `files` 数组、单项或复查用的 `objects` 数组。
- 产出时才能确定清单的动作可声明 `callbacks: {/save: {}}`，由使用方绑定 `save: {$store.prepare: {}}`。
  动作用 `await ctx.call(input.save, { files })` 传入整批原件。

## 只托管附件核验

只读动作 `$store.check` 使用执行端的原件或附件目录和[文件限额](../README.md#配置限额和链接时长)，不取 R2 凭据、不查确认索引，也不校验链接时长。CLI 的 `object check` 默认读 JR Settings，动作不读。

按锁安装名为 `store` 的依赖，可用完整发行件或[完整插件包](#接入插件包)。在使用方 `jr.yaml` 的现有 `exports` 中合并以下动作和服务入口：

```yaml
exports:
  actions:
    verifyFiles: {module: ./verify.yaml, readOnly: true}
  services:
    verify: {actions: [verifyFiles]}
```

同目录的 `verify.yaml` 写 `run: {$store.check: {files: {$input: {}}}}`。传给 `$verifyFiles` 的是**引用数组**，不再套一层 `files`。

1. 为服务进程设置 `OBJECT_STORE_BLOBS`，指向获准读取的本机内容目录绝对路径（服务状态文件同级的 `blobs/`）。只允许附件时不设 `OBJECT_STORE_ROOT`。
2. 管理员在已核对的测试实例上用 `{manifest: /srv/app/jr.yaml, entry: verify}` 执行 `preview-attach`。换成使用方清单的实际路径，不填 `alias`。
3. 确认只开放 `verifyFiles` 后，在原输入中加 `revision: <preview.revision>`，执行 `attach`。

### 核对重复引用

假设服务已保存 `hello`（5 字节，无换行），将以下请求存为 `refs.yaml`：

```yaml
defs:
  source: {sha256: 2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824, size: 5}
run:
  $verifyFiles: [{$ref: '#/defs/source'}, {$ref: '#/defs/source'}]
```

1. 默认实例上选新号：`global-jr batch submit --id verify-1 refs.yaml`。
2. 用 `global-jr batch wait verify-1` 查原单。`items[0].status` 应为 `done`，`items[0].result` 为 `{files: 2, distinct: 1, bytes: 5}`。

传引用不会补件。提交中断先查原号；确认因缺件失败，向该实例补齐内容后再用新号。`batch submit --inputs` 只授权向指定 JR 服务补件，上传到 R2 须另行授权。

## 从源码打包

准备 Bun，在 JR 仓库根运行 `bun run setup:dev`，同时恢复插件和它链接的 Settings 等源码包的依赖。
进入 `plugins/extensions/object-store`，运行 `global-jr pack ../object-store.tgz` 生成新包。

完整插件包同时提供 JR 命令、动作和两个 Node 入口。单选包不含根 `jr.yaml`，仍会生成两个客户端文件。
只公开全参数客户端时，在 `target: pack` 的构建请求中指定 `entries: {modules: ["./access.mjs"]}`；只公开默认客户端则改选 `./defaults.mjs`。

联调源码时可把 `store` 的值换成插件清单的相对路径；`example.txt`、`access.mjs` 和 `defaults.mjs` 只在构建或打包时生成。

## 默认 Node 入口

`openObjectStore` 与 CLI 共用 [Settings 配置](../README.md#选择存储配置)和[凭据授权](../README.md#授权读取凭据)。从 `@just-run/object-store/defaults.mjs` 导入，运行时无需 JR 或 Bun。
也可像下例直接使用构建目录，保留同级的 `index/` 及 SQL 文件。下例会上传原件，执行前先确认授权。

```js
import { openObjectStore } from "./defaults.mjs";
const store = await openObjectStore(); // 或传入命名 profile，例如 "work"
const receipt = await store.prepare("report.pdf");
// 核准接收方后再出链，勿把链接写入日志或回执。
const url = await store.url(receipt);
```

`openObjectStore(profile?, context?)` 可用 `context` 指定 `cwd`、`home`、`jrHome`、`env` 和受信注册的 `providers`。
更改目标或策略后须重新打开。每次调用是一个批次，凭据在首次联网或签名时按授权取用，不跨批缓存。

### 自定义凭据来源

由受信 Node 应用注册取钥函数，设置只选择注册名。沿用[存储配置](../README.md#选择存储配置)中的未命名配置和 `credentials: {from: work-r2}`。
在 `~/.config/jr/settings/.providers.yaml` 给该绑定选择 `local`：

```yaml
providers:
  work-r2:
    use: local
    with: {entry: reports}
    allow:
      - {plugin: '@just-run/object-store', profile: default, field: credentials}
```

`await openReports(readPair)` 只打开配置，首次联网或签名时才取钥。
传入的 `readPair(entry, signal)` 应返回含 `accessKeyId` 和 `secretAccessKey` 的对象或对应的 Promise。

```js
import { openObjectStore } from "./defaults.mjs";

export function openReports(readPair) {
  function local({ entry }, signal) {
    if (entry !== "reports") throw Error("未授权的凭据项");
    return readPair(entry, signal);
  }
  return openObjectStore(undefined, { providers: { local } });
}
```

注册仅对这个客户端生效；内置 CLI 不会加载应用代码。若 CLI 也需要同一来源，可由受信启动程序为子进程提供环境变量，绑定仍用 `env`。未注册的实现会报错，不会换用其他凭据。
