# 同一个动作，为什么发行件接入失败，pnpm 包却能运行？

2026-12-28 · JR `5faa2ea` · Linux x86_64 · Node.js 26.8.2 · Bun 1.4.4 · pnpm 11.9.0。

[#24](https://github.com/zxyycom/just-run/issues/24) 的 `object-store.check` 本身只核对本机文件。
完整发行件把 CLI 用的 Settings 加载器编进了核验模块；普通包把 Settings 留作 Node 依赖。托管对这两种布局的处理不同。
**换成 pnpm 可以改变接入结果，但不能证明核验已经独立，也不能证明所有取值动作都随提交固定。**

## 还原完整发行件和普通包

用 `bun run build <新目录>` 构建完整 JR。三个应用均沿用题中的 `check-demo`，只开放 `verifyFiles`，
组合为 `run: {$store.check: {files: {$input: {}}}}`。每组使用独立临时目录、来源和空实例。

| object-store 0.8.0 的来源 | 离线安装后预览 | 确认接入和提交 |
| --- | --- | --- |
| 原始完整发行件 | 409，`actions.mjs` 要求字面量模块路径 | 未接入 |
| 仅改变核验入口的完整发行件 | 200 | 接入成功，缺件失败，补件后成功 |
| 原始插件经 JR `pack`、pnpm 安装 | 200 | 接入成功，缺件失败，补件后成功 |

1. **发行件**：用 [artifact](../../../plugins/distribution/artifact.ts) 完整构建，
   `publish` 到各自的临时本地源。第二组仅在作者副本增加 `probe.ts`，内容为
   `export { check } from "./actions.ts";`，列入包文件，将 `check` 指向 `./probe.ts#check`。两组均保留 CLI 和其他动作。
2. **普通包**：同一构建入口选 `pack`。应用以 `file:./plugin.tgz` 依赖原包，绑定改为
   `{package: "@just-run/object-store"}`。由完整 JR 准备[随版 Settings](../../../plugins/install/docs/dependencies.md#pnpm-与工作区)。
3. **按锁打包**：依次运行 `install --in .` 和 `install --in . --frozen-lockfile`，核对各自的锁文件未变。
   移开发行源后运行 `bundle <安装包> --jr <完整 JR> --in .`。
4. **离线安装**：移开作者副本、打包项目、原 JR 和发行缓存，用空 `PATH` 和 Node 绝对路径运行安装包的 `--dir <新目录>`。
5. **托管**：用随包 JR 在回环地址启动服务，`OBJECT_STORE_BLOBS` 指向实例附件目录。
   对安装版 `project/jr.yaml` 的 `verify` 入口执行 HTTP `preview-attach`，按预览修订执行 `attach`。
6. **核验**：提交两份相同的摘要和长度引用，上传 `hello` 后另交新单。两组成功结果均为 `{files: 2, distinct: 1, bytes: 5}`。

另将作者目录直接交给 `pnpm pack`，安装后预览因资源尚未生成返回 409。清单仍指向 TS 文件，包内缺少声明的两个客户端和 SQL。
这与上表的变量导入错误不同。[资源准备](../../../plugins/extensions/object-store/build.ts)发生在归档前。

## 出现差异的环节

[构建器](../../../plugins/build/index.ts)按源模块复用输出。[清单](../../../plugins/extensions/object-store/jr.yaml)选中
`#check` 后，[同一模块](../../../plugins/extensions/object-store/actions.ts)仍引入 CLI 默认配置。
完整构建与只选 `check` 的 `actions.mjs` 逐字节相同。两份完整发行件各自从构建目录、源、缓存到离线安装目录，核验入口字节均未变。

| 入口 | 本次 SHA-256 前 16 位 | 构建记录和实际导入 |
| --- | --- | --- |
| `actions.mjs` | `d19f8b32036d5d98` | 含 Settings 的 `global.ts`、Local 的 `modules.ts` 和变量导入 |
| `probe.mjs` | `4f7700646243ed3a` | 两个模块被裁掉；同一发行件仍有原 `actions.mjs` |
| pnpm 包的 `actions.ts.mjs` | `e4ee5b5efab3ef55` | 裸包导入 `@just-run/settings`；其 `index.mjs` 仍有变量导入 |

[托管服务](../../../plugins/service/state/files.ts)递归分析入口与相对模块，遇到裸包则按包目录和声明依赖复制。
独立对照：字面量延迟导入可接入并执行；变量导入放在同一模块的未调用导出里仍返回 409，移到未选动作的独立模块则通过。

## 哪些动作也受影响？

另对三个插件完整构建、发布到临时源并按锁恢复。各用只读 YAML 调用一个动作，只做 HTTP 预览。

| 动作 | 预览 | 该动作是否需要 Settings |
| --- | --- | --- |
| [System One check](../../../plugins/extensions/system-one/commands.ts) | 409，`commands.mjs` | 只展开输入并检查；与发送入口共模块 |
| [Magpie status](../../../plugins/extensions/magpie/src/settings.ts) | 409，`gateway.mjs` | 需要读取网关路径 |
| [System Monitor systemSnapshot](../../../plugins/extensions/system-monitor/jr.yaml) | 200 | 不需要；与其他动作共模块 |

为排除同模块其他动作的影响，另建一个只导出以下函数的插件。分别从两个 [Settings 入口](../../../plugins/settings/docs/development.md#从-node-调用)
导入 `createSettings`，直接运行两个发行模块都返回 80。

```ts
export async function read() {
  const config = createSettings({ id: "@demo/contrast", fields: { quality: 80 } });
  return (await config.resolve("quality")).values.quality;
}
```

- `@just-run/settings`：完整发行件预览 409，JR `pack` 后用 pnpm 安装可接入并返回 80。
- `@just-run/settings/layers`：完整发行件可接入并返回 80。它只合并普通值，替换默认入口会改变支持的设置语义。

## 接入修订能固定哪些实现？

在上述默认入口的 pnpm 组，按[单字段取值](../../../plugins/settings/docs/requests.md#为单个字段填写动作)配置
`quality: {$readPolicy: 42}`。临时 `JR_HOME/jr.yaml` 的 `readPolicy` 指向乘二或乘三函数。
先跑普通单，再提交待激活单。确认状态为 `held` 后只切换全局清单的函数路径，重新预览但不重新接入，激活原单，再交新单。

| 全局绑定切换 | 切换前普通单 | 接入修订 | 原待激活单 | 切换后新单 |
| --- | ---: | --- | ---: | ---: |
| 乘二 → 乘三 | 84 | 相同 | 126 | 126 |
| 乘三 → 乘二 | 126 | 相同 | 84 | 84 |

这次变的是[设置取值时选择的全局动作](../../../plugins/settings/global.ts)，没有证据表明服务换掉了已接入的业务模块。
是否应将这类间接调用纳入[提交绑定](../decisions/261216-freeze-hosted-bindings-per-submission.md)，需要单独决定。

**建议**：让离线核验直接绑定只依赖本机核验能力的实现，按原完整发行路径复验。转导是实验对照，裁剪结果取决于构建器。
真正依赖全局取值的入口，应先明确何时选定实现，再判断交付方式。此次未验证 Windows、真实远端存储或服务重启恢复。
