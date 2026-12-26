# 调用方只准备自己需要的东西

Linux x64，独立检出 `9e92be7`，内核 `6f8563c`。Node 26.8.2、Bun 1.4.4、pnpm 11.9.0。
使用临时 HOME、JR_HOME 和离线缓存。源码用 `bun run setup:dev` 和 `bun run setup:plugin extensions/magpie extensions/mihomo extensions/system-one` 准备。

## 不安装 JR 的计数命令

只复制[笔记模块](../../../examples/command-tree/text.mjs)，启动新进程调用 `count({text:"  Notes  "})`，结果是 5。

另取 `plugins/{contracts,paths,dsl,inputs,cli}` 置于空目录，不提供根依赖、执行器、内核、Native Process 或 Runtime。
每个有锁的包运行 `pnpm install --prod --offline --frozen-lockfile --ignore-scripts --ignore-workspace`。16 条链接用 `realpath -e` 核对，均在副本内。

在 CLI 包内用 `node --no-global-search-paths` 从 `@just-run/cli/tree` 导入 `runCommand`，传入树 `{"<text>":"./text.mjs#count"}`，回调直接调用相同的函数。
帮助退出 0，缺参退出 2，传 `"  Notes  "` 输出 `5` 并退出 0。三次只执行了一次业务函数。
用 `node:module` 的加载钩子记录到 CLI 的 tree、command、invocation，Contracts 的 commands、model，Inputs 的 source、Paths 的 fingerprint 和业务模块。
生产安装还包含 DSL；它未参与这次解析。改为导入执行入口 `@just-run/cli/target` 则缺包报错。

## 选择动作和回调

只复制同一笔记项目，在源码入口执行 `count`。模块加载记录包含该副本的 `text.mjs` 和执行层的 `runtime.ts`。
计数仍为 5，直接传空文本将得到 0，但这里空文本和数字都因 Schema 校验失败退出 1。
只换 `transform` 的回调，`$upper` 得到 `NOTES`，`$bracket` 得到 `(Notes)`。

```sh
node tests/projects/capabilities.integration.ts count transform
node --test --test-concurrency=2 tests/projects/{project,targeted-loading,mounts,composition}.test.ts tests/execution/schema-inputs.test.ts
```

专项和 48 项常规测试通过。另从[分片示例](../../../examples/plugin-callbacks.md#复用上传器的分片函数)提取代码，在另一空目录复跑。
只公开上传时，按提供方查、调 `storage.split` 都失败；自行绑定模块能得到 `["fr","am","e"]`，提供方列表不变。
公开后才能按提供方得到同一结果。三次上传都得到 `offline://fr/am/e`。

## 独立交付

按[独立笔记命令](../../../plugins/cli/examples/command-tree/standalone.md)在另一空副本准备同样五个包，新建消费项目，用 `link:../cli` 引用公开模块。
用 Bun 的 `--no-install build` 和 `--metafile=inputs.json` 核对 10 个输入：入口、笔记、CLI 四个模块、Contracts 两个模块、Inputs 和 Paths 各一个模块。没有执行器、内核、Runtime 或 Settings。
只取单个 `notes.mjs`，移开源码，`count "  Notes  "` 得到 5，`count ""` 得到 0，`count --help=cli` 展示示例，缺参时标准输出为空且退出 2。

## 同一份输入，不同来源

没有 Settings 的副本直接传解释器路径和从批次文件取值，结果相同。按[共用值](../../../plugins/settings/README.md#共用一个值)从空设置开始，
专属的 `user` 覆盖 `shared:user`，撤销专属值后恢复共用路径；撤销共用值后不再返回该字段。全局仍有值时则回退到 `shared:global`。

直接给 CLI 命令树、给文档审阅传入口列表，再改为从同一份清单取值，计数同为 5，审阅结果相同。
只破坏签名，独立 CLI 退出 2，JR 项目调用退出 1。[单独读取文档入口](../../../plugins/extensions/document-review/README.md#从项目清单取得阅读入口)后审阅仍成功。
设置、解析、声明边界、文档审阅和媒体设置的定向测试合计 37 项通过。

## 集成对照

```bash
for case in projects/{structured-cli,capabilities} distribution/{cli-plugin,build-composition,descriptions,declarations}; do
  node "tests/$case.integration.ts" || break
done
bun run gate --scope projects --scope distribution --scope execution --scope integrations
```

上述六项通过。独立检出门禁中 projects 在 120 秒上限处失败；单独 `node --test --test-concurrency=2 tests/projects/*.test.ts` 通过 199 项，原区同一门禁复跑 10 项通过，2 项未选择。以上是补查生产依赖之前的结果。

## 生产依赖补查

以 `9e92be7` 的插件副本为对照，阻断各包的可选 peer：普通 Settings、Service 客户端和构建插件的版本查询都在 DSL 的调度策略导入处失败。
Settings 只允许一个 run 和可选的 defs，客户端只检查请求外层，版本查询只读文档。三者无需加载调度策略。

修正后用两份副本检查：

- 复制 Contracts、Paths、DSL、Inputs、CLI、Project 和 Settings，逐包按上述生产锁命令恢复。不提供执行器、内核、Runtime、Service、Manager 或根依赖。35 条链接都在副本内。用 `createSettings({id:"fixture",fields:{quality:80}}).resolve()` 取得 80。加载记录只有 Settings、Contracts、Paths、DSL、Project。少掉 Project 则缺包名校验实现。
- 另取上述包、Service 和 Build 的源码及其本地依赖，故意不提供执行器和内核。读取笔记版本为 `1.0.0`，客户端接受回环端口 6789 并拒绝无效地址，普通设置仍取到 80，导入 `@just-run/dsl/request` 明确缺少执行器。该负例不是完整安装 Service 的方法。

`node tests/distribution/artifact-version.integration.ts`、`artifact-build.integration.ts` 以及 Service 的 `service-client.integration.ts`、`events.integration.ts` 均通过。
源码完整执行仍需要[相关 peer 和开发链接](../../../docs/development/guide.md#单独消费源码入口)。不把补链试验当成库的发布契约。

## 预检与执行的分界

- 默认值 80、显式覆盖 75、实际请求取值 85。普通取值和单个 run 的预检不导入执行器，真正运行请求才加载。随版库通过 `settingsPackage` 内联执行器；单独消费只依赖 ajv、yaml，Node、TypeScript 和独立命令均可用。
- 另测缺内核时，服务客户端普通提交和查询可用。带本地文件且不指定调度时，5 字节的 `notes` 成功替换成附件引用；加上 `schedule` 后缺执行器则明确失败，未二次上传。
- 用 `node --test` 同跑 `tests/service/client-boundary.test.ts`、Execution 的 inputs、requests、document、Projects 的 settings-boundary 和 Integrations 的 settings-package，15 项通过。交付 Settings 按随版库验证，不是把含管理命令挂载的源码项目整个打包。
- Linux 上没有验证 Windows、真实服务或外部媒体。下一阶段按指定来源和安装包核对升级与调用。

最后在独立检出运行 `bun run gate --all --plugin extensions/magpie --plugin extensions/mihomo --plugin extensions/system-one`，14/14 通过。按改动列表逐文件比对后并入原区。未以开发包间的手工补链替代生产恢复。
