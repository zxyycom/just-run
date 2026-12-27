# JR 版本、附件取回和托管接入分别在哪一步出错？

2026-12-27 · JR `77a6a87` · Linux x86_64 · Node.js 26.8.2 · Bun 1.4.4。
使用临时目录、独立用户目录与 `JR_HOME`、回环服务和合成输入。下文记录改动前的行为和对照实验，不代表已修复或发布。

## 谁提供运行中的 JR 版本？

[#20](https://github.com/zxyycom/just-run/issues/20) 的错误出现在 `show`，但不是查询命令特有的。
[清单契约](../../composition/manifest.md)要求 `runtime` 精确匹配运行中的 JR。
独立 Node 包 [@just-run/runtime](../../../plugins/runtime/package.json) 的版本不是这项校验的输入。

`168bca1` 同时引入了这项要求和常量 `0.1.0`，当时根项目也是这个版本。
在 `0aa38df` 和 `6515e60` 中，根清单分别升为 0.2.0、0.3.0，校验常量均未变。

### 换制品，保持项目不变

在仓库根用 `bun run build <新目录>` 构建 JR，再对同一份源码调用
[`artifact`](../../../plugins/build/artifact.ts)，传入 `{directory: ".", out: "<另一新目录>", version: "0.9.7"}`。

0.9.7 只用于试构建。两份随版 Settings 的版本分别为 0.3.0、0.9.7。
只复制各自的 `just-run.min.mjs` 到空目录，指定 `JR_INVOKED_AS=global-jr`。

消费项目版本固定为 1.7.0，只导出一个返回输入的 `echo` 动作。对同一个项目分别运行
`deps --in .`、`show --in .`、`search --in .` 和 `run run.yaml`（请求为 `run: {$echo: {ok: true}}`）。

| 项目要求 | 两份制品的 deps | 两份制品的 show、search 和 run |
| --- | --- | --- |
| 省略 | 成功 | 成功 |
| 0.1.0 | 成功 | 成功 |
| 0.3.0 或 0.9.7 | 成功 | 均报当前为 0.1.0，包括要求与试构建版本一致时 |

两份制品的 [check](../../../plugins/launcher/check.ts) 都只报告 Node.js 条件和入口，没有给出 JR 发行版本。
[发行集成测试](../../../tests/distribution/release.integration.ts)固定用 0.1.0 作成功样本、0.2.0 作冲突样本；
它能检查要求是否随锁保留，却无法发现宿主升级后判断仍停在原版。

### 换无关依赖，保持调用目标不变

在源码入口下，应用直接绑定本地 `good` 和另一份发行依赖 `other`。锁里只有 `other`，版本 1.0.0、平台 `default`。
只改变 `other.runtime`，既不引用它的动作，也不读取它的制品：

- 省略或填 0.1.0：`show --in <应用> echo --from good --kind action` 成功，`run --in <应用> <请求>` 调用 `$good.echo` 返回 `{ok: true}`。
- 填 0.3.0：两者都在读锁时报错，指向 `other`。

[选源](../../../plugins/sources/source.ts)先读使用方锁，再按别名选依赖。
[锁读取](../../../plugins/sources/release.ts)的 `readPins → readPin → pinData` 对每个条目执行 `checkRuntime`，浏览模式也一样。
因此即便常量改为 0.3.0，另一份要求 0.1.0 的未选依赖仍会挡住目标。需分开考虑**谁提供版本**和**哪些对象需要匹配**。
见[宿主身份讨论](../issue-drafts/261227-identify-jr-host.md)。

## 哪些附件失败可以补传？

[#23](https://github.com/zxyycom/just-run/issues/23) 的 [客户端](../../../plugins/service/client.ts)只有收到 HEAD 404 才会补传。
用 [serve](../../../plugins/service/server.ts) 启动空实例，以同一测试身份对 `/blobs/<摘要>` 发请求。
摘要取自无换行的 `hello`。每一行先 HEAD、再 GET，两次之间不改存储；最后验证正确内容能否补回。

| 现场 | HEAD | GET | 正确 PUT |
| --- | --- | --- | --- |
| 尚未存入 | 404 | 500 | 200 |
| 内容正确 | 200 | 200，字节一致 | 无需补传 |
| 等长损坏，内容为 `xxxxx` | 404 | 500 | 200，复查 HEAD、GET 均为 200 |
| 摘要路径本身是目录 | 404 | 500 | 500，无法靠补传恢复 |
| 附件根被普通文件占用 | 500 | 500 | 未测 |

另将 `other` PUT 到 `hello` 的摘要下：原件缺失和已存在时都返回 500，原有正确内容没有被替换。

[存储层](../../../plugins/service/state/blobs.ts)的 `verified` 对缺失、损坏和非普通文件都不返回句柄。
`has` 将三者转为 false，`get` 抛普通错误，上传摘要不符也抛普通错误。
HTTP 层只给 false 映射了 404，没带状态的异常都落到 500。
[已有测试](../../../tests/execution/inputs.test.ts)能检出错件、验证补传，却没有经过 HTTP 这一步。

**建议**：存储层区分可以补传的缺件或坏件、上传内容不符和存储故障，路由再映射为 404、明确的 4xx 和 5xx。
摘要路径被目录占用属于存储故障。保留校验后用同一文件句柄下载的做法，不在 GET 前再调一次 `has`。

新增回归应比较同一现场的 HEAD、GET 及补传结果；只把 GET 的所有异常改成 404 会在后两行误报。

## 为什么只选 check 仍然无法托管？

[#24](https://github.com/zxyycom/just-run/issues/24) 的 [object-store 清单](../../../plugins/extensions/object-store/jr.yaml)
让离线核验和其他动作指向同一个 `actions.ts`。[构建器](../../../plugins/build/index.ts)按模块路径复用制品，检查所需成员是否存在，
并不为每个成员生成单独的依赖集合。[托管服务](../../../plugins/service/state/files.ts)必须在加载前找齐所选模块的依赖。

对 object-store 0.8.0 全量调用 `artifact`，再传 `entries: {actions: ["check"]}` 单选。
两份 `actions.mjs` **逐字节相同**。

构建记录包含 Settings 和 [Local 的模块加载器](../../../plugins/local/modules.ts)，产物中仍有变量导入。
即使本次核验不执行这些代码，托管方也不能据此忽略导入。

用题中的只读 YAML 组合直接绑定临时提供方清单，保持动作契约不变，在空实例上先做以下预览：

| 入口 | preview-attach |
| --- | --- |
| 完整构建的 `actions.mjs#check` | 409，要求字面量模块路径 |
| 可收集的 `import("./reader.js")` | 200 |
| `import(variable)` | 409，指出对应模块 |
| 临时模块只写 `export {check} from ".../actions.ts"`，再用 Bun 构建 | 200 |

核对最后一项只接入 `verifyFiles`、没有规则后按预览修订执行 `attach`。
将 `OBJECT_STORE_BLOBS` 指向测试实例附件目录，传入两份相同的 5 字节引用。缺件时任务失败，上传 `hello` 后新任务返回
`{files: 2, distinct: 1, bytes: 5}`。

**建议**：将离线核验实现移到独立模块，让 `check` 直接指向它，保留动作名和托管检查。
临时转导只证明分开入口足以改变结果，不保证每次打包都会裁掉未用依赖。

正式验收还需从完整发行件按锁安装、打包并展开应用再接入。
本次没有发布、访问 R2、验证 Windows 或修改真实服务。
