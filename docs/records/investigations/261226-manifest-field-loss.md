# 哪些转换会丢失清单字段？

2026-12-26 · JR `fc0d5c8` · Linux x86_64 · Node 26.8.2 · Bun 1.4.4。构建、发行源和安装样例均用本机独占目录，未对外发布。

追踪到 6 处按已知字段重建数据的转换。可见后果包括随版的 `time.after` 丢失说明，以及 `use` 改写路径时丢失用户配置。
[扫描计数](#扫描范围和计数)还包括专用输入校验，不能用来估算缺陷数量。

## 构建、发行和读锁

在 `studio@1.0.0` 的顶层 `capabilities`、`exports.futureGroup.draw` 和 `exports.actions.draw.capabilities`
各写入 `{images: 6, commands: [nested]}`。动作模块只返回输入。

先用 `readAll` 和 [`deliveryDefinition`](../../../plugins/declarations/manifest.ts) 确认三处都有值，再分段核对：

| 转换 | 实际结果 |
| --- | --- |
| [Build 的 `build`](../../../plugins/build/index.ts) | 全量构建的 `build.json` 没有自定义导出组，动作内的字段还在 |
| [Build 的 `publishArtifacts`](../../../plugins/build/index.ts) | 索引和版本目录里的 `jr.yaml` 都缺顶层字段，也没有已在构建时丢失的导出组 |
| [Sources 的 `pinData`](../../../plugins/sources/release.ts) | 分别为发行描述和锁补齐三处数据，单独调用 `releaseMetadata` 和 `locked`，都只保留动作内的字段 |

[缓存物化](../../../plugins/sources/cache.ts)与[离线快照](../../../plugins/delivery/releases.ts)从锁中去掉来源等内部字段后写清单。到这一步，先前丢掉的字段已经无法恢复。

### 旧锁的缓存身份

取[文档元数据测试](../../../tests/projects/descriptions.test.ts)中 `reader@1.0.0` 的 `old`，来源为 `/tmp/feed.yaml`。
在上述平台，`directory(old)` 相对 `JR_HOME` 的路径为：

```text
cache/d6596e9e55f517e3d5780f940d44a03e/1.0.0/74fc4900e24654c7949d1ea56bb997c3f5c5b05234a12d08e2ec975533c0f82e
```

反转顶层键序后，[`checkRevision`](../../../plugins/sources/cache.ts) 通过，`directory` 却不同：前者比较排序后的内容，后者使用原序列化结果。
经 `locked` 重读后路径恢复一致。再向旧锁顶层加 `extra: {test: 1}`，旧读取器返回的序列化结果与未加时相同。

## 随版说明

用 [`prepare({version: "0.1.0"})`](../../../scripts/resources.ts) 生成随版资源，把 8 份清单分别写到空目录。
用 [`show`](../../../plugins/manager/index.ts) 的 `kind: action` 比较源码和制品的同名动作。

另在进程内给 Time 和 Manager 的源清单各加一项 `extra: {paths: [demo], nested: {commands: [raw], nullable: null}}`，原文件保持不变。

| 生成器 | 观察 |
| --- | --- |
| [`bundledActions`](../../../scripts/resources.ts) | 5 份清单都缺顶层 `description`；Time 的 `extra` 丢失 |
| [`toolActions`](../../../scripts/tool-actions.ts) | 3 份清单保留说明；Manager 的 `extra` 丢失 |

32 项中只有 [`time.after`](../../../plugins/time/jr.yaml) 依赖顶层说明回退。列表和点查的“计算下一次巡检的绝对毫秒时刻”都变为 `""`；
点查的样本 `{at: 1000, delay: 5000}` 仍在。这里比较的是生成的清单，未执行随版模块。

## 依赖路径

在没有锁的项目中写入以下绑定。`studio/jr.yaml` 是本地有效发行清单，项目名为 `studio`。

```yaml
plugins:
  studio:
    module: ./studio/jr.yaml
    dev: true
    extra: {custom: 6}
```

用独立的 `HOME` 和 `JR_HOME` 调用 [Manager 的 `use`](../../../plugins/manager/index.ts)，`in` 填项目目录，`target` 填该发行清单的绝对路径。
`module` 变为 `studio/jr.yaml`，`dev` 保留，`extra` 消失。

单独调用 [`manifestState.change` 和 `render`](../../../plugins/install/state.ts) 也能复现。路径拼写未变时对象完整。
[`fetchTarget`](../../../plugins/install/install.ts) 在已有匹配锁时可以沿用原引用，不能用这一分支验证首次改写。

## 读取和校验的对照

以下对照发生在写出之前。输入被拒绝与字段被静默丢弃是两种不同结果。

- **读原值**：定义 `defs.images: 6`，把 `{item: {$ref: "#/defs/images"}}` 分别放在顶层和动作内的 `capabilities`。
  [`readAll`](../../../plugins/declarations/manifest.ts) 在前者保留引用，在后者返回 `{item: 6}`。差异来自[清单展开](../../../plugins/dsl/manifest.ts)。
- **调用动作**：同一模块声明两个动作，只有一个添加 `capabilities`。[`findAction`](../../../plugins/actions/read.ts) 能读出新增字段，
  [`callAction`](../../../plugins/actions/index.ts) 只执行未添加字段的动作。[普通请求](../../../plugins/local/requests.ts)调用两者都能返回原输入。
- **专用输入**：向 [`package` 或 `release` 引用](../../../plugins/sources/references.ts)、[服务入口](../../../plugins/declarations/services.ts)、
  [回调契约](../../../plugins/contracts/bindings.ts)分别加同名字段，都由接受变为拒绝。是否允许扩展要看该输入的契约。

## 列表何时读取动作契约？

用 Node 记录 [`show`](../../../plugins/manager/discovery.ts) 的同步和异步文件读取。只统计专用契约文件，不以次数推断耗时。

源码项目 `studio@1.2.3` 公开动作 `draw`（版本 `3.0.0`、`schema: ./draw.json`）、`other`（`schema: ./types.yaml#/input`）和同名命令 `draw`。
使用方绑定为 `a`，挂载 `peek: a#cli/draw`。

| 查询 | 返回顺序 | 契约读取 |
| --- | --- | --- |
| 提供方混合列表 | 动作 `draw`、动作 `other`、命令 `draw` | 两份文件各一次 |
| 提供方动作列表或 `from: a, kind: action` | `draw`、`other` | 两份文件各一次 |
| 仅列命令 | 提供方列 `draw`，使用方列 `peek` | 均为零 |
| 按种类点查动作 `draw` | 该动作的详情 | 只读 `draw.json` |

另用[依赖路径样例](#依赖路径)，`studio@1.0.0` 只公开一个动作，外置契约为 `input.json`。按直接别名列动作，默认选版和显式选 `1.0.0` 均读取该文件两次：
[核对制品](../../../plugins/sources/artifact-store.ts)异步读取一次，[解析动作](../../../plugins/actions/declarations.ts)同步读取一次。选未安装的 `2.0.0` 则在读契约前报错。

## 扫描范围和计数

以 `git ls-files -- plugins scripts jr.yaml` 为输入。排除测试、示例、基准、夹具和 `_resources` 目录，
以及测试文件、类型声明、`package.json`、`tsconfig.json` 和 `pnpm-lock.yaml`。

检查 297 个 TS、JS、Python、Rust 实现文件和 88 个 YAML、JSON 文件。未查子模块、依赖和仓外插件。
上述 6 处按写出路径人工追踪，不是对所有对象构造的穷举。

- 递归统计 YAML、JSON 解析后的 `additionalProperties: false`：28 个文件中 95 处，非扩展 19、扩展 76。
  另有 5 个源码文件中 7 处同名布尔字面量，包括[从类型生成契约](../../../plugins/declarations/index.ts)。不能用生成器行数推算运行时契约数。
- 手写检查按文件计。检索对象键遍历、集合差、允许字段表及键数与固定字段组合，再人工确认至少一个分支会拒绝表外字段。
  命中 61 个文件；4 个扩展的 `python.mjs` 与 `native-process/python.mjs` 逐字相同，合并后至少 57 份实现文件。

共享检查函数按定义文件计，不按调用次数计。以下目录均相对 [plugins](../../../plugins)，同一文件只归一组。

| 领域 | 文件数 | 复核位置（未标后缀为 `.ts`） |
| --- | ---: | --- |
| 插件声明 | 5 | `actions/index`、`contracts/bindings`、`declarations/{command-runtime,services}`、`sources/references` |
| 构建与交付 | 11 | `build/{artifact,index,release,resources,version}`、`delivery/{pnpm,site}`、`distribution/artifact`、`install/install`、`sources/{release,sources}` |
| 查询和管理 | 5 | `cli/tree`、`declarations/{documentation,inspect,references}`、`manager/index` |
| 执行与请求 | 12 | `dsl/{task-expansion,tasks}`、`execution/scheduling/{relations,resource-policy,scheduler}`、`inputs/inputs`、`local/{deployment,modules}`、`native-process/python.mjs`、`runtime/{bindings,remote,service}` |
| 服务 | 9 | `service/` 下的 `host/{control,host,queue,trigger-rules}`、`index`、`remote/remote`、`server`、`state/{attachments,catalog}` |
| 设置 | 5 | `settings/{callbacks,contract,providers,requests,schema}` |
| 扩展 | 10 | `extensions/` 下的 `audio-kit/audio.py`、`image-kit/{board,main,measurements}.py`、`object-store/{local,originals,references}`、`pick-board/model.mjs`、`plot-kit/plot.py`、`video-kit/video.py` |
