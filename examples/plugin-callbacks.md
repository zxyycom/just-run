# 用回调传入上传动作

[准备 jr](../docs/installation.md#运行-jr)，用本地字符串模拟上传。先在使用方手写[回调约束](../docs/plugins.md#回调参数)，再用 TypeScript 声明生成同样的约束。第二步需要 Bun。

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
```

`generate.mjs` 写 `export default (input, ctx) => ctx.call(input.upload, input.image);`，`store.mjs` 写 `export default value => "offline://" + value;`。把下面一行保存为 `request.yaml`：

```yaml
run: {$generate: {image: frame, upload: {$store: {}}}}
```

1. `global-jr preview request.yaml` 检查回调表达式、目标绑定和空对象占位。普通 `slots` 会按目标输入规则检查原值；本例的 `store` 只收字符串，在普通槽位传 `{}` 会预检失败。
2. `global-jr run request.yaml` 返回 `[{"id":"default","result":"offline://frame"}]`。`ctx.call` 传入的实参先通过回调的 `schema`，再满足目标的输入要求。把 `image` 换成数字，预览仍通过，运行会在执行 `store` 前失败。
3. 结果先满足目标的 `resultSchema`，再按调用方的回调返回约定验收。复用同键结果时仍检查本次调用方的要求；未取用的回调不执行。

## 从声明构建发行版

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
2. 在 `consumer/jr.yaml` 的 `plugins` 下把整个 `generate` 条目换成 `media: ../author/feed/jr.yaml`，保留 `store`。把原请求里的 `$generate` 改成 `$media.generate`，`image` 用 `frame`。
3. 在 `consumer/` 执行 `global-jr install --project .`，然后用 `global-jr plugin info media.generate --project .` 核对 `/upload` 的参数、返回类型和注释。`global-jr run request.yaml` 的 `result` 仍是 `"offline://frame"`。

字段说明见[从声明生成帮助和校验规则](../docs/plugins.md#从声明生成帮助和校验规则)。

## 给数组中的每项指定回调

要上传两张图，不能在同一项里用同一个 `input.upload` 依次传两个不同的值。随仓的 [video-a](local.yaml) 把 `/media/*/from` 声明为普通槽位，把 `/media/*/via` 声明为回调。[处理函数](plugins/video.mjs)逐项用 `await ctx.get(item.from)` 取素材，再用 `await ctx.call(item.via, source)` 上传。省略某项的 `via` 就直接使用该项素材。

这个例子独立于上面的构建步骤。在含有 `examples/` 的[工作目录](README.md)把以下请求保存为 `pair.yaml`：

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
2. 用原请求运行 `global-jr run --config examples/local.yaml pair.yaml`。`/media/0/via` 和 `/media/1/via` 分别收到 `start` 和 `end`，返回的 `result.media` 中两个 `value` 依次为 `offline://image-host-a/start` 和 `offline://image-host-a/end`。
