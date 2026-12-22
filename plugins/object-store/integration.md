# 在 JR 项目和发送端接入对象存储

插件包 `@just-run/object-store` 提供 `object` 命令和 `check`、`prepare`、`resolve` 三个动作。动作返回统计或[对象回执](README.md#使用回执)，临时读链接由受信发送端签发。

## 接入插件包

准备 JR、Node.js 24.18+、Bun、pnpm 11.9.0 和 tar。将 `object-store.tgz` 放在使用方项目的上一级目录。在使用方的 `jr.yaml` 中声明依赖别名 `store`，把命令改名为 `storage`：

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

核对 `source` 为 `pnpm:@just-run/object-store`。将 `OBJECT_STORE_ROOT` 设为查询结果中的 `directory`，在使用方运行 `jr storage check --env <directory>/files.yaml`（替换为实际路径），对照[离线检查结果](README.md#启用与离线试用)。保留压缩包供按锁恢复。

源码联调可将 `store` 的值换成插件清单的相对路径。随包样例中的 `example.txt` 只在构建或打包时生成。

## 传递原件和引用

动作只读[执行端的环境变量](README.md#选择存储配置)。`batch submit --inputs` 只授权将附件补传到所选 JR 服务，**不授权上传 R2**。`check` 和 `prepare` 都须获准读取本机原件；插件不会凭摘要到其他服务取件。

例如，JR 服务已保存内容为 `hello`（无换行）的附件。把 `OBJECT_STORE_BLOBS` 显式设为该服务状态文件同级的 `blobs/` 绝对路径。在使用方将下列请求存为 `check.yaml`，运行 `global-jr run check.yaml`：

```yaml
defs:
  source: {sha256: 2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824, size: 5}
run:
  $store.check:
    files:
      - {$ref: '#/defs/source'}
      - {$ref: '#/defs/source'}
```

1. `$store.check` 离线核对[原件清单](README.md#指定原件版本)。上述两个位置内容相同，预期 `result` 为 `{files: 2, distinct: 1, bytes: 5}`。
2. 确认允许外传并配置存储后，换成 `$store.prepare`，用同一清单按需上传。保存结果中的对象回执：`objects` 按输入顺序保留两个位置，只确认一个对象。
3. 将这份回执作为 `$store.resolve` 的输入复查。原件已移走也能查，不补传；缺件时按[重试规则](README.md#复用与失败重试)处理。

只读动作也可提供整个 `files` 数组、单项或复查用的 `objects` 数组。若产出时才能确定清单，产出方可声明 `callbacks: {/save: {}}`，由使用方绑定 `save: {$store.prepare: {}}`，再调用 `await ctx.call(input.save, { files })`。

## 在受信 Bun 进程内出链

从包内 `access.mjs` 导入函数，保留同目录的 `hit.sql`。以下接口仅读本机确认索引；不同于 CLI 的 `url`，它们不访问 R2 复查。默认签名器使用执行端的本机凭据。

- **按回执整批交付**：`await readLinks(receipt, signal)` 读取环境绑定，返回与输入位置对应的链接数组。缺少有效确认时先用 `$store.resolve` 复查。自备签名器可作为第三个参数传入 `open(target)`，异步返回带 `sign(sha256)` 的对象。
- **按内容只取命中项**：用 `destination(storageProfile("default"))` 或 `destination(process.env)` 取得绑定。对不超过 `maxBytes` 的原件调用 `identify(buffer)`，将结果组成 `items`，执行 `await confirmedLinks(items, binding, signal, "hits")`。返回的 Map 以摘要为键。未命中或出链失败时，由调用方决定是否保留原件发送。

同一摘要的长度或类型冲突会中止出链。打开签名器后会重新核对期限；若等待期间确认失效，本次调用失败。只向 JR 返回业务结果。
