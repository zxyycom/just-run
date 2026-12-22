# 在 Node 或 JR 中接入私有 R2

[Node 发送端](#在受信-node-进程内出链)可直接分享单个原件。[JR 项目](#接入插件包)用动作传递统计或[对象回执](README.md#使用回执)，由受信发送端在交付时签发链接。两种方式均需 Node.js 24.18+。

## 在受信 Node 进程内出链

在应用中安装插件包后，按下例导入。也可直接使用构建目录中的 `access.mjs`，保留同级的 `index/` 及其中的 SQL 文件，改用相对路径导入。运行时无需 JR 或 Bun。

先确认允许上传原件并核准接收方。将示例目标和路径换成[实际配置](README.md#选择存储配置)，由调用方提供凭据和发送函数 `send`。链接有效期 15 分钟，持有者即可读取，不要写入日志或 JR 结果。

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

`createObjectStore` 从参数取得目标和路径。省略 `root` 时用创建客户端时的工作目录，读取附件须另传 `blobs` 绝对目录。凭据 `accessKeyId` 和 `secretAccessKey` 成对传入；两项都省略时才从[执行环境](README.md#选择存储配置)读取。

`file` 可以是相对路径字符串或[原件清单](README.md#指定原件版本)中的一项。三个方法都可省略 `signal`（`AbortSignal`）。

| 调用 | 结果 |
| --- | --- |
| `await store.share(file, signal)` | 核对原件，按需上传，返回一个 URL 字符串 |
| `await store.prepare(file, signal)` | 核对原件，按需上传，返回单项回执 |
| `await store.url(receipt, signal)` | 复查并返回一个 URL，无需原件。只接受单项回执或仅含一个引用的 `{objects: [...]}` |

### 仅凭本地确认批量出链

以下函数也从 `access.mjs` 导入，须传 `AbortSignal`。它们只查本机索引，默认从执行环境取签名凭据。

- `await readLinks(receipt, signal)` 从环境读取存储配置，按回执顺序返回链接数组。缺少确认时，先用 `resolve` 复查。
- `await confirmedLinks(items, binding, signal, "hits")` 只返回命中项，结果为以摘要为键的 Map。对每份原件调用 `identify(buffer)` 组成 `items`，单件不超过 `maxBytes`；用 `destination(process.env)` 或 `destination(storageProfile("work"))` 取得 `binding`。

自备签名器时，在上述参数后追加 `open(target)`，返回带 `sign(sha256)` 方法的对象或相应的 Promise。

## 接入插件包

在 JR 项目中使用现成的 `object-store.tgz`，准备 JR、pnpm 11.9.0 和 tar。将包放在使用方项目的上一级目录，在使用方的 `jr.yaml` 中把依赖命名为 `store`，把命令挂载为 `storage`：

```yaml
plugins:
  store: {package: '@just-run/object-store'}
exports:
  cli:
    storage: store#cli/object
```

在使用方目录运行：

```sh
global-jr add ../object-store.tgz --project .
global-jr project info store --project .
jr storage --help
global-jr plugin info prepare --alias store --kind action --project .
```

核对 `project info` 的 `source` 为 `pnpm:@just-run/object-store`。将 `OBJECT_STORE_ROOT` 设为返回的 `directory`，运行 `jr storage check --env "<directory>/files.yaml"`（替换为实际路径），对照[离线检查结果](README.md#启用与离线试用)。保留压缩包供按锁恢复。

## 传递原件和引用

JR 动作只读[执行端环境变量](README.md#选择存储配置)。在上面的使用方目录沿用 `OBJECT_STORE_ROOT`，将下列请求存为 `check.yaml`，运行 `global-jr run check.yaml`：

```yaml
defs:
  source: {path: example.txt}
run:
  $store.check:
    files:
      - {$ref: '#/defs/source'}
      - {$ref: '#/defs/source'}
```

1. `$store.check` 离线核对同一原件的两个位置，预期首项 `result` 为 `{files: 2, distinct: 1, bytes: 5}`。
2. 获准外传并配置存储后，换成 `$store.prepare` 按需上传。保存首项 `result` 中的回执：`objects` 保留两个位置，只确认一个对象。
3. 复查时将回执传给 `$store.resolve`，无需原件，缺件时按[重试规则](README.md#复用与失败重试)处理。要交付整批，直接将回执传给同一配置下的 `jr storage url --env -`，用[受信管道](README.md#选择命令)接收链接。

**替换原件**：`check` 和 `prepare` 都须获准读取原件。`defs.source` 可换为[指定版本](README.md#指定原件版本)的路径或 JR 附件的 `{sha256, size}`。用附件时，显式设 `OBJECT_STORE_BLOBS` 为已授权的本机内容目录绝对路径（JR 服务状态文件同级的 `blobs/`）。`batch submit --inputs` 只授权向所选 JR 服务补件，上传到 R2 须另行授权。

**从其他动作取值**：只读动作可提供整个 `files` 数组、单项或复查用的 `objects` 数组。产出时才能确定清单的动作可声明 `callbacks: {/save: {}}`，由使用方绑定 `save: {$store.prepare: {}}`，再调用 `await ctx.call(input.save, { files })` 传入整批原件。

## 从源码打包

另备 Bun，在插件源码目录运行 `global-jr install --project . --frozen-lockfile`，再用 `global-jr pack ../object-store.tgz` 生成新包。仅联调源码时可把 `store` 的值换成插件清单的相对路径；`example.txt` 和 `access.mjs` 只在构建或打包时生成。
