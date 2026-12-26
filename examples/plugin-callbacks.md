# 用回调传入上传动作

[准备 JR](../docs/composition/tools.md#运行-jr)。先用两个离线函数模拟存储，只改请求就能切换实现。需要发布时，再按[从声明构建发行版](#从声明构建发行版)准备构建工具。

## 手写回调

在空目录里创建 `consumer/`，进入该目录准备以下文件。

`jr.yaml` 中用 `callbacks` 按 JSON Pointer 声明回调，路径本身就是槽位：

```yaml
plugins:
  generate:
    module: ./generate.mjs
    callbacks:
      /upload: {schema: {type: string}, resultSchema: {type: string}}
  store:
    module: ./store.mjs
    schema: {type: string}
  archive: ./store.mjs#archive
```

`generate.mjs` 写 `export default (input, ctx) => ctx.call(input.upload, input.image);`。它只需要知道上传动作接受素材名、返回地址。

`store.mjs` 提供两种离线实现：

```js
export default value => "offline://" + value;
export const archive = value => "archive://frames/" + value;
```

把下面一行保存为 `request.yaml`：

```yaml
run: {$generate: {image: frame, upload: {$store: {}}}}
```

1. `global-jr preview request.yaml` 检查动作绑定和回调占位。`{}` 标明实参由 `generate` 在运行时提供。

2. `global-jr run request.yaml` 返回 `[{"id":"default","result":"offline://frame"}]`。这次 `store` 收到的实参是 `"frame"`。

试着在请求副本中把 `image` 换成数字。这里的 `generate` 没有声明输入 Schema，所以预览仍通过；运行时数字不满足 `/upload` 的字符串约定，在调用 `store` 前失败。见[回调校验时机](../plugins/actions/docs/binding.md#回调参数)。

## 换一个存储动作

需要归档时，把下面的请求保存为 `archive.yaml`。与 `request.yaml` 相比，只换了 `upload` 指向的动作：

```yaml
run: {$generate: {image: frame, upload: {$archive: {}}}}
```

运行 `global-jr run archive.yaml`，`result` 变为 `"archive://frames/frame"`。同一份 `generate.mjs` 可以处理两条请求，使用方通过 `upload` 选择存储方式。

上传动作也可以由另一个项目提供。要单独试用它内部的一个步骤，见[复用上传器的分片函数](#复用上传器的分片函数)。

## 从声明构建发行版

构建需要 Bun 和提供 `typescript/unstable/sync` 的 TypeScript（本例使用 7.0.2）。使用独立版 JR 时，在作者项目中准备该开发依赖。使用方运行已生成的契约时无需 TypeScript。

在 `consumer/` 旁新建 `author/`，复制一份 `generate.mjs` 到其中，并写入 `author/input.d.ts`：

```ts
export interface GenerateInput {
  image: string
  /** 上传素材并返回地址。 */
  upload: (source: string) => Promise<string>
}
```

在作者的 `jr.yaml` 中指定导出类型，`file` 相对该清单：

```yaml
name: media
version: 1.0.0
description: 用指定的上传器处理素材
exports:
  actions:
    generate:
      module: ./generate.mjs
      declaration: {file: ./input.d.ts, export: GenerateInput}
```

1. 在 `author/` 依次执行 `global-jr build`、`global-jr publish`，默认生成 `author/feed/jr.yaml`。

2. 在 `consumer/jr.yaml` 的 `plugins` 下把整个 `generate` 条目换成 `media: ../author/feed/jr.yaml`，保留 `store` 和 `archive`。在 `request.yaml` 和 `archive.yaml` 中把 `$generate` 改成 `$media.generate`。

3. 在 `consumer/` 执行 `global-jr install --in .`，用 `global-jr show generate --from media --in .` 核对 `/upload` 的参数、返回类型和注释。重新运行两份请求，`result` 应分别与安装前一致。

再用请求副本试一次数字 `image`。这次生成的输入 Schema 已要求 `image` 为字符串，**预览就会失败**，无需执行回调。见[从声明生成帮助和校验规则](../plugins/actions/docs/contracts.md#从声明生成帮助和校验规则)。

## 给数组中的每项指定回调

要上传两张图，给每张图一个[独立的回调位置](../plugins/actions/docs/binding.md#回调参数)，这样两次调用可以传不同实参。

[`video-a`](local.yaml) 把 `/media/*/from` 声明为普通槽位，把 `/media/*/via` 声明为回调。[处理函数](plugins/video.mjs)逐项用 `await ctx.get(item.from)` 取素材，再用 `await ctx.call(item.via, source)` 上传。省略某项的 `via` 就直接使用该项素材。

本例只需完整发行版中的 `examples/local.yaml` 和 `examples/plugins/`。按[示例说明](README.md)复制这两项，在含有 `examples/` 的工作目录把以下请求保存为 `pair.yaml`：

```yaml
run:
  $video-a:
    prompt: 从首帧过渡到尾帧
    duration: 5
    ratio: '16:9'
    media:
      - {role: first, from: start, via: {$image-host-a: {}}}
      - {role: last, from: end, via: {$image-host-a: {}}}
```

1. 运行 `global-jr preview --config examples/local.yaml pair.yaml`。两处 `via` 都能通过预检；改成 `via: {}` 或 `via: {$image-host-a: start}` 都会失败。

2. 用原请求运行 `global-jr run --config examples/local.yaml pair.yaml`。`/media/0/via` 和 `/media/1/via` 分别收到 `start` 和 `end`。

   返回的 `result.media` 中两个 `value` 依次为 `offline://image-host-a/start` 和 `offline://image-host-a/end`。

## 复用上传器的分片函数

在空目录里按[手写回调](#手写回调)准备 `consumer/`，旁边新建 `storage/`。用素材名模拟分片，每片最多两个字符，不发送文件。

`storage/parts.mjs`：

```js
export const split = name => name.match(/.{1,2}/gu) ?? [];

export async function send({image, via}, ctx) {
  const parts = await ctx.call(via, await ctx.get(image));
  return "offline://" + parts.join("/");
}
```

`storage/jr.yaml` 只公开 `upload`，把 `split` 和 `send` 留给内部组合使用：

```yaml
plugins:
  split: ./parts.mjs#split
  send:
    module: ./parts.mjs#send
    slots: [/image]
    callbacks: {/via: {}}
exports:
  actions:
    upload: ./upload.yaml
```

`storage/upload.yaml` 用 [`$input`](../plugins/actions/docs/binding.md#项目入口) 取得调用方传来的素材名，指定 `split` 作为 `send` 的回调：

```yaml
run: {$send: {image: {$input: {}}, via: {$split: {}}}}
```

### 从使用方对照三种调用

在 `consumer/jr.yaml` 的 `plugins` 下加上 `storage: ../storage/jr.yaml`，把下面的请求保存为 `consumer/parts.yaml`：

```yaml
run: {$generate: {image: frame, upload: {$storage.upload: {}}}}
```

以下命令都在 `consumer/` 运行。每一步都跑这三条命令，比较提供方的 `entries`、上传地址和分片结果：

```sh
global-jr deps storage --in .
global-jr run parts.yaml
global-jr run storage.split frame
```

1. **只用上传动作**。列表只有 `upload`。上传得到 `offline://fr/am/e`，但直接调用 `storage.split` 报未绑定。
2. **自行绑定源码**。在 `consumer/jr.yaml` 的 `plugins` 下加上 `localSplit: ../storage/parts.mjs#split`。
   另跑 `global-jr run localSplit frame`，`result` 是 `["fr","am","e"]`。上面三条命令的结果都不变。
3. **通过提供方调用**。在 `storage/jr.yaml` 中把 `split` 一行从 `plugins` 移到 `exports.actions`，与 `upload` 对齐。
   列表现在有 `upload` 和 `split`。上传地址不变，`storage.split` 返回和 `localSplit` 相同的分片。

自行绑定需要能读取受信源码，路径变动时要自己跟进。[公开入口](../docs/composition/exports.md#路径与可见性)让使用方不必知道模块路径；发行包不一定包含原来的源码文件。
