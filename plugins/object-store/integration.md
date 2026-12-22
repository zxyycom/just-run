# 在 JR 项目和发送端接入对象存储

单个原件可在[受信 Node 进程内出链](#在受信-node-进程内出链)，无需启动 JR。需要在 JR 中编排时，用 `check`、`prepare`、`resolve` 三个动作传递统计或[对象回执](README.md#使用回执)，最后由受信的 CLI 或 Node 发送端出链。

## 接入插件包

在 JR 项目中安装现成的 `object-store.tgz`，准备 Node.js 24.18+、JR、pnpm 11.9.0 和 tar，无需 Bun。将包放在使用方项目的上一级目录。在使用方的 `jr.yaml` 中声明依赖别名 `store`，把命令改名为 `storage`：

```yaml
plugins:
  store: {package: '@just-run/object-store'}
exports:
  cli:
    storage: store#cli/object
```

在使用方目录安装并核对来源、命令和动作输入：

```sh
global-jr add ../object-store.tgz --project .
global-jr project info store --project .
jr storage --help
global-jr plugin info prepare --alias store --kind action --project .
```

核对 `project info` 返回的 `source` 为 `pnpm:@just-run/object-store`。将 `OBJECT_STORE_ROOT` 设为其中的 `directory`，在使用方运行 `jr storage check --env "<directory>/files.yaml"`（替换为实际路径），对照[离线检查结果](README.md#启用与离线试用)。保留压缩包供按锁恢复。

**从源码打包**：另备 Bun，在插件目录运行 `global-jr install --project . --frozen-lockfile`，再用 `global-jr pack ../object-store.tgz` 生成新包。仅联调源码时可将 `store` 的值换成插件清单的相对路径；`example.txt` 和 `access.mjs` 只在构建或打包时生成。

## 传递原件和引用

动作只读[执行端的环境变量](README.md#选择存储配置)。`check` 和 `prepare` 都须获准读取本机原件。传路径时显式设置 `OBJECT_STORE_ROOT`，用 `{path}` 取当前文件，或用 `{path, sha256}` [锁定版本](README.md#指定原件版本)。

JR 的 `batch submit --inputs` 只授权将附件补传到所选 JR 服务，**不授权上传 R2**。插件不会凭摘要到其他服务取件。例如，服务已保存内容为 `hello`（无换行）的附件。把 `OBJECT_STORE_BLOBS` 显式设为该服务状态文件同级的 `blobs/` 绝对路径。在使用方将下列请求存为 `check.yaml`，运行 `global-jr run check.yaml`：

```yaml
defs:
  source: {sha256: 2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824, size: 5}
run:
  $store.check:
    files:
      - {$ref: '#/defs/source'}
      - {$ref: '#/defs/source'}
```

1. `$store.check` 离线核对原件。上述两个位置内容相同，预期 `result` 为 `{files: 2, distinct: 1, bytes: 5}`。
2. 确认允许外传并配置存储后，换成 `$store.prepare`，用同一清单按需上传。保存 `result` 中的回执：`objects` 按输入顺序保留两个位置，只确认一个对象。
3. 将这份回执作为 `$store.resolve` 的输入复查。原件已移走也能查，不补传；缺件时按[重试规则](README.md#复用与失败重试)处理。要发送整批，在同一配置下将回执传给 `jr storage url --env -`，用[受信管道](README.md#使用回执)接收链接。

只读动作也可提供整个 `files` 数组、单项或复查用的 `objects` 数组。若产出时才能确定清单，产出方可声明 `callbacks: {/save: {}}`，由使用方绑定 `save: {$store.prepare: {}}`，再调用 `await ctx.call(input.save, { files })`，一次传入整批原件。

## 在受信 Node 进程内出链

安装插件包后，直接导入 `@just-run/object-store/access.mjs`。也可从构建目录取出 `access.mjs`，保留同级的 `index/` 目录及其中的 SQL 文件，改用相对路径导入。

以下示例由受信调用方传入凭据和发送函数 `send`。将目标和路径换成[实际配置](README.md#选择存储配置)，只把链接交给获准的接收方，不写入日志或 JR 结果。

```js
import { createObjectStore } from "@just-run/object-store/access.mjs";

export async function sendReport({ accessKeyId, secretAccessKey }, send, signal) {
  const store = createObjectStore({
    account: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", bucket: "private-reports",
    prefix: "reports/tmp", scope: "team-a", index: "/srv/reports/confirm.sqlite",
    root: "/srv/reports/out", accessKeyId, secretAccessKey,
  });
  const url = await store.share("report.pdf", signal);
  await send(url);
}
```

凭据 `accessKeyId` 和 `secretAccessKey` 要成对传入。两项都省略时，客户端从[执行环境](README.md#选择存储配置)读取，不混用两种来源。

`file` 可以是相对路径字符串，也可以是[原件清单](README.md#指定原件版本)中的一项。省略 `root` 时以创建客户端时的工作目录为准；读取附件须另传 `blobs` 绝对目录。以下三个方法的 `signal`（`AbortSignal`）均可省略。

- `await store.share(file, signal)` 核对原件，按需上传，返回一个 URL 字符串。
- `await store.prepare(file, signal)` 核对原件并按需上传，返回单项回执，不出链。
- `await store.url(receipt, signal)` 复查并返回一个 URL，无需原件。只接受单项回执或 `{objects: [单个引用]}`。

### 只用本地确认批量出链

从同一个 `access.mjs` 导入以下函数。它们不查询 R2，需传入 `AbortSignal`，默认从执行环境读取签名凭据。

- `await readLinks(receipt, signal)` 从环境读取存储配置，按回执顺序返回链接数组。缺少确认时，先用 `resolve` 复查。
- `await confirmedLinks(items, binding, signal, "hits")` 只为命中项返回以摘要为键的链接 Map。`items` 是对各原件调用 `identify(buffer)` 得到的数组，单件不超过 `maxBytes`；`binding` 用 `destination(process.env)` 或 `destination(storageProfile("work"))` 取得。

自备签名器时，可在上述参数后追加 `open(target)` 函数，返回带 `sign(sha256)` 方法的对象或相应的 Promise。
