# Design

离线安装包保留收集时确认的运行清单。归档、安装和升级按相同的运行约束检查文件。

## Context

[常规 Node 交付](../../docs/records/decisions/261228-prepare-publishable-node-projects.md)允许使用方用 pnpm 恢复依赖。本案针对目标机不能恢复依赖、需随包带齐运行文件的场景，修复平台误判无需先改变常规制包。

[Delivery](../../plugins/delivery/bundle.ts)已区分本地模块、资源和[按锁交付的发行快照](../../plugins/delivery/releases.ts)。[归档器](../../plugins/delivery/archive.ts)却会按文件名限制可移植性，[受管目录检查](../../plugins/delivery/managed.ts)也可能把同名样本当成清单。现行规则见[目标平台与可移植性](../../plugins/delivery/docs/directory.md#目标平台与可移植性)。

## Goals / Non-Goals

让打包、安装和升级对同一份内容采用一致的目标要求。保留独立入口、可组合清单、外置资源和[项目自己的依赖](../../docs/records/decisions/261224-separate-jr-and-project-dependencies.md)。不要求目标机安装 Bun，不由 JR 校验 SQL 方言。

## Decisions

### Intended Change

按[交付目标决策](../../docs/records/decisions/261225-derive-installation-targets-from-artifacts.md)，已知冲突优先于可移植声明；证据不足时保留目标限制。

1. 收集时复用已锁发行模块。对本地 JS 仍用 Bun 分析导入，按原布局交付。需要按路径读取的文件沿用[资源清单](../../plugins/build/docs/resources.md)，不靠内联特定插件的 SQL 解决一般问题。
2. 在已有收集和读取步骤中，结合 `deliveryPortable`、实际依赖、快照和布局判定目标。取消普通文本的后缀准入表，只按消费关系识别真正的清单，不增加一轮磁盘遍历。
3. 应用归档在摘要覆盖的载荷中附加实际 JR 清单与本地运行包清单路径。读取时核对路径及文件身份。固定的包根、生产锁、快照和链接仍按布局检查；路径只能增加检查。受管记录保留启动时需复核的额外包边界。
4. 完整构建在独立安装器编译后写入能力标记，收集时核对实际入口和摘要。无法确认能力时提示重新构建。保留无附加路径的旧包读法。

### Resulting Impacts

- 用本地静态导入、原路径读取资源和按锁交付插件做对照。移走源码与构建缓存后，核对组合、启动、资源内容、构建次数和重复字节。
- 比较改名的真实子清单与同名坏样本。同一文件兼作资源和入口时仍检查运行约束。保留原生模块、平台快照、生产锁限制和链接布局反例。
- 核对[安装入口](../../plugins/delivery/install.ts)自解、独立 `--from`、纯 JR 的 `--source` 及原地升级。混用新打包器与旧 `--jr` 不得产生随包安装器读不了的包。旧格式 1 不追溯放宽，既有格式 2 仍可读，升级失败保留旧版。
- 本次在 Linux 验收判定结果与实际安装。跨系统运行需在相应系统用同一份制品另验。

## Risks / Trade-offs

仅看路径无法区分同名样本与运行清单。让安装器重做 Bun 导入分析会破坏纯 Node 安装前提。只保存收集器已知、布局无法恢复的路径，不给每个数据文件标类型。

旧安装器即使读格式 1 也会解析同名坏样本，单纯降级不能保证自解可用。入口能力以实际文件为准，不按 JR 版本猜测。

## Open Questions

无阻塞实施的问题。跨系统可用性由相应目标机的独立验收确认。

## Implementation Observations

JR `ebf5d07`，Linux x86_64，Node 26.8.2，Bun 1.4.4。以下为隔离实验，不是新的公开用法。

### 同一组合能否跳过编译和归档

用 `bun run build <新目录>` 构建 JR，按[发行依赖夹具](../../tests/distribution/delivery-releases.test.ts)准备 TXT、SQL 两组本地发行件。
插件只编译一次，YAML 动作调用它按相对路径读取 `SELECT 1;`，不执行 SQL。安装依赖后移走发行源，清空 PATH，用绝对路径运行 Node。

| 对照 | 结果 |
| --- | --- |
| 原项目执行 `global-jr run --in <项目> <请求>` | 两组成功；换空 `JR_HOME` 后都提示缺件。锁不含代码 |
| 用 `bundle` 制作应用包 | 两组安装后的插件与原件字节一致。改用导入相邻模块的本地 JS 入口，缺 Bun 时打包失败，恢复 Bun 后两模块仍原样交付 |
| 移走作者项目和缓存，只复制收集所得 `project/`，另备同版 `just-run.min.mjs` | 在新目录、空 `JR_HOME` 下均可调用。SQL 组未压缩的 `project/` 为 6 个文件、833 字节，`jr/` 为 162 个文件、7,165,257 字节 |
| 直接运行暂存目录的 `start.mjs jr run` | 缺安装清单，被拒绝 |

另将 `collectBundle` 的结果直接交给 `installTree`，与正常自解安装对照。每组两份安装的 245 个受管条目相同，`start.mjs jr run` 均返回 `SELECT 1;`，**目标要求却可能不同**：

| 资源 | 直接安装，未传目标 | 自解安装 |
| --- | --- | --- |
| TXT | `1/linux-x64` | `2/any` |
| SQL | `1/linux-x64` | `1/linux-x64` |

`collectBundle` 不返回合并后的可移植声明，`installTree` 默认本机；归档路径由 `writeArchive` 继续判定。
把归档目标传给直接安装后，两边安装清单完全一致，不能据此说两条路径已能独立得到相同要求。未覆盖第三方 Node 包、跨版本 JR、真实服务、升级或跨系统运行。

### 强制合并两次时的资源定位

复制 [schema.sql](../../plugins/extensions/object-store/index/schema.sql) 到独立目录。用 `bun build --target=node --format=esm` 先构建插件 `lib.mjs`，再构建引用它的应用 `main.mjs`，对照 metafile 和最终 Node 输出：

| 插件怎样取 SQL | 第一次构建的输入 | 仅用 Node 运行最终入口 |
| --- | --- | --- |
| `readFileSync(new URL("./schema.sql", import.meta.url))` | 仅插件源码 | 缺文件报 ENOENT，把 SQL 放到最终入口旁后字节一致 |
| `import data from "./schema.sql" with {type:"text"}` | 插件源码及 SQL | 不带外置 SQL 也能输出相同内容 |

只验证了这两个最小样本，未改动真实插件，也不能由此推断 Node 可直接运行构建专用导入语法。

### 文件名能否说明用途

在 `570b2ed` 的 Linux 隔离环境，完整构建后用 `bundle` 并自解。仅有 SQL 资源时得到 `1/linux-x64`；坏样本 `fixtures/jr.yaml` 导致安装失败。

同一资源目录含声明 `os: [linux]` 的包清单和一个模块。只改根清单，让模块从纯样本变为真实动作，两次均为 `1/linux-x64`，目录内容相同。安装器没有模块分析结果，无法从该目录复原消费关系。

### 按运行清单交付的验收

Linux x86_64，Node 26.8.2、Bun 1.4.4、pnpm 11.9.0。使用隔离用户目录、`JR_HOME`、临时目录与离线存储。以下完整构建和最终门禁对应 `55447a7` 的提交内容。

**应用。** 用 `bun run build <新目录>` 准备 JR。项目声明可移植，动作从 `main.mjs` 静态引用 `show.mjs`。
另带语法损坏的 `fixtures/jr.yaml` 和声明排除 Linux 的样本 `fixtures/package.json`。

逐版执行 `global-jr bundle`，移开作者项目，清空接收方 PATH 后用绝对路径调用 Node。

- `1.0.1` 的 SQL 自解和 `install.mjs --from` 独立安装得到相同安装清单。原地依次升级至 TXT、无后缀、自定义后缀和 JS 内联值，版本逐次变化。
  五版都为 `2/any`，通过 `start.mjs jr run` 调用都返回 `SELECT 1;`。未执行数据库语句。
- 检查载荷中的 `project/`，每版只含一份 SQL 字节。外置版 6 个文件，内联版 5 个。用 PATH 中转记录 Bun 调用并转给真实 Bun：本地单入口静态导入调用一次。
- 另将同一资源放在本地发行插件中。恢复锁后移开发行源再打包，Bun 调用为零。移开作者目录和缓存再自解，得到 `2/any`，模块与 SQL 逐字节不变，调用锁定动作返回原文。

**兼容。** 用 `570b2ed` 和新构建交叉验证。新打包器配旧 `--jr` 时纯 JR 与应用均拒绝且未生成输出。
旧独立安装器尝试用新 SQL 包升级失败，原清单不变且可调用。

新安装器可读原格式 1 的应用包和原格式 2 的纯 JR 包。新版纯 JR 自解与本地 `--source` 得到相同清单，共 231 个受管条目。

**专项检查。** `node --test --test-concurrency=1` 运行以下两组测试，64 项全部通过。

- 发行侧： delivery-bundle、delivery-releases、delivery-targets。
- 安装侧：delivery-archive、managed-delivery。

另验 ignored-optional-delivery、bundled-packages 的真实 pnpm 集成和 project-delivery 双目录安装升级，均通过。

门禁初跑暴露安装结果类型缺口，已显式声明。另有一项测试将临时路径中的 `targets` 误认为返回字段，改用中性临时目录，未改该测试。
双目录演练需将本地工具链的 pnpm 11.9.0 放在 PATH 首位，存储需预热锁定的 YAML 包。使用仓库对应的缓存副本复验通过。

`bun run gate --low-memory` 选中 5 项全部通过，进程组峰值采样 550 MiB，未检查声明文件内部。Windows 未实跑；格式和平台判定结果不代表跨系统运行已经验证。
