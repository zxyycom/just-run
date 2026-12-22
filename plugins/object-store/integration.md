# 在 JR 项目和发送端接入对象存储

先按[插件说明](README.md#选择存储配置)配置执行端。JR 动作交接[对象回执](README.md#使用回执)，由有权接触临时链接的发送端负责出链。

## 接入插件包

将插件包放在使用方项目的上一级目录。在使用方的 `jr.yaml` 中声明依赖别名和命令名：

```yaml
plugins:
  store: {package: '@just-run/object-store'}
exports:
  cli:
    storage: store#cli/object
```

在使用方目录执行 `global-jr add ../object-store.tgz --project .`，用 `jr storage --help` 核对命令。查动作输入用 `global-jr plugin info prepare --alias store --kind action --project .`。源码联调时可把 `store` 的值换成指向插件清单的相对路径。

## 传递原件和引用

动作使用执行端的环境变量。只有在授权将内容传到外部存储后，才把读取权限用于上传。

1. `$store.check` 离线核对[原件清单](README.md#指定原件版本)。`$store.prepare` 用同一清单按需上传并返回回执。整个 `files` 数组或其单项都能由只读动作提供。
2. 例如，同机 Generate 返回的 `{files: [{sha256, size}]}` 可以直接交给这两个动作。将 `OBJECT_STORE_BLOBS` 显式指向对应的 `JR_GENERATE_ROOT`。若执行端只有摘要，让持有原件的一方先准备对象。
3. 后续步骤将回执传给 `$store.resolve` 复查，或用只读动作提供 `objects` 数组。复查只需对象引用。中断后由调用方按[重试规则](README.md#复用与失败重试)继续。

若产出时才能确定清单，产出方插件可声明 `callbacks: {/save: {}}`，使用方绑定 `save: {$store.prepare: {}}`。产出方执行 `await ctx.call(input.save, { files })`，交给回调的是文件引用。

## 在受信 Bun 进程内出链

从包内 `access.mjs` 导入函数，保留同目录的 `hit.sql`。以下接口仅读本机确认索引；不同于 CLI 的 `url`，它们不访问 R2 复查。默认签名器使用执行端的本机凭据。

- **按回执整批交付**：`await readLinks(receipt, signal)` 读取环境绑定，返回与输入位置对应的链接数组。缺少有效确认时先用 `$store.resolve` 复查。自备签名器可作为第三个参数传入 `open(target)`，异步返回带 `sign(sha256)` 的对象。
- **按内容只取命中项**：用 `destination(storageProfile("default"))` 或 `destination(process.env)` 取得绑定。对不超过 `maxBytes` 的原件调用 `identify(buffer)`，将结果组成 `items`，执行 `await confirmedLinks(items, binding, signal, "hits")`。返回的 Map 以摘要为键。未命中或出链失败时，由调用方决定是否保留原件发送。

同一摘要的长度或类型冲突会中止出链。打开签名器后会重新核对期限；若等待期间确认失效，本次调用失败。只向 JR 返回业务结果。
