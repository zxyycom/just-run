# 文件名、入口名和版本号分别能说明什么？

2026-12-27 · JR `77a6a87` · Linux x86_64 · Node.js 26.8.2 · Bun 1.4.4。
这是对八项反馈的调查和方案建议，不是已采用的决策或已发布的行为。

最值得调整的是两处判断：交付方在收集时知道文件的用途，归档后却靠文件名猜；执行方知道自己是哪一版，读锁方却在还没选定入口时用固定版本校验所有依赖。
其他问题有各自的处理边界，无需给 JR 增加一套统一的推断框架。

## #25：换个文件名，安装条件为什么就变了？

[#25](https://github.com/zxyycom/just-run/issues/25) 问的是同一份应用能否在不同系统安装。对题中只有 `SELECT 1;` 的资源，
**建议 `.sql` 与 `.txt` 同判为 `2/any`**。这不保证目标机的数据库能执行该语句。

### 三个对照

在独立的 `HOME`、`JR_HOME` 和临时目录下用 `bun run build <新目录>` 完整构建 JR。每组用新目录，在 `input/` 准备应用，执行：

```sh
JR_INVOKED_AS=global-jr node "$dist/just-run.min.mjs" bundle ./test.install.mjs --jr "$dist" --in ./input
node ./test.install.mjs --dir ./app
```

**对照一：换名或改内容。** `dist` 指向上述构建目录。应用为 `resource-demo@1.0.0`，无插件，资源数组只有表中一项。
除末行外，JR 与应用均声明可移植。12 组都能本机安装，安装后资源与原件逐字节相同。

| 内容 | 文件名 | 实际 format / platform |
| --- | --- | --- |
| `SELECT 1;` | `schema.txt` | 2 / any |
| 同上 | `schema.sql`、`LICENSE`、`terms.jr-future`、`plugin.node` | 均为 1 / linux-x64 |
| `MZ reader notes` 或字节 00 01 02 | `schema.txt` | 均为 1 / linux-x64 |
| `{"os":["linux"]}` | `fixtures/package.json` 对比 `fixtures/example.json` | 1 / linux-x64 对比 2 / any |
| `deliveryPortable: false` | `fixtures/jr.yaml` 对比 `fixtures/example.yaml` | 1 / linux-x64 对比 2 / any |
| `SELECT 1;`，应用未声明可移植 | `example.txt` | 1 / linux-x64 |

**对照二：不申请跨平台。** 资源为一行故意不闭合的 YAML：`error: [`。两个包都能生成。
`fixtures/sample.yaml` 能安装，`fixtures/jr.yaml` 却在安装时报“无法解析清单”。
[受管目录检查](../../../plugins/delivery/managed.ts)会把项目内非 node_modules 路径下同名文件当成组件清单。

**对照三：真实插件。** 用 [artifact](../../../plugins/build/artifact.ts) 完整构建 object-store 0.8.0。
将构建记录中 12 个入口和资源逐个交给 [portableFile](../../../plugins/delivery/targets.ts)，只有四个 `index/*.sql` 返回 false。
用相同字节、换成普通 `.txt` 路径重试，四个都返回 true。这是文件级对照，未测完整应用按锁恢复。

### 问题在哪一层

[收集器](../../../plugins/delivery/bundle.ts)已经分开处理清单、运行模块、数据引用、Node 包边界和资源。
它能识别改名且通过合并声明限制的子清单，最终却只把一棵文件树和一个可移植布尔值交给[归档器](../../../plugins/delivery/archive.ts)。
后者再按后缀、字节前缀和文件名猜用途，返回 false 时没有区分“已有冲突”和“还无法确认”。

- 加 `.sql` 会把每种新资源格式变成 JR 的维护工作。只改为 UTF-8 检查，仍会把纯文本的系统专用命令当成通用文件，反过来图片和字体也不因是二进制就依赖某个 CPU。
- `resources` 只说明“要交付”。[Rank](../../../examples/service/rank/actions.mjs) 会执行资源中的脚本，[Object Store](../../../plugins/extensions/object-store/confirm.ts) 则读取 SQL。同一文件还可能被资源目录和模块引用同时选中。
- 不能把所有嵌套清单都当成样本：模块上级的 `package.json` 会影响 Node 如何解释该模块。也不能把每个同名文件都当成运行依赖。

### 建议：按实际用途收集限制，按证据合并

1. **收集时保留用途**。沿用现有收集步骤，按交付相对路径记录真正参与解析的清单、运行模块、包边界、生产锁、发行快照和布局限制。
   数据文件不需要逐项登记类型；同一路径有多个用途时合并限制，不能因也在资源目录里就免检。
2. **区分作者承诺和可核对的限制**。沿用 JR 和应用各自的 `deliveryPortable`，由作者承担动态执行、工具和业务环境的验证。
   对普通文本取消后缀准入表，不改成危险后缀表。保留 Node 原生模块、平台快照、链接布局、子清单否决及[随包锁的约束](../../../plugins/delivery/docs/directory.md#目标平台与可移植性)。
3. **把原因带到打包结果**。至少区分声明不足、明确限制、证据不足，附相对路径和来源。例如“选中了平台专用发行快照”和“无法确认该文件用途”应有不同的处理建议。
   作者声明不能推翻已知限制；目标机与实际运行包的要求冲突时仍须拒绝，不能用制作机平台代替兼容校验。
4. **让读写双方能复核同一件事**。读端能从已有布局和声明复原的事实不重复保存。
   如果必须传递只有收集方知道的路径集合，先用“真子清单、同名坏样本、同路径多用途”验证能否复原，再决定是否需要带版本的最小索引。
   不能只凭新加的“数据”标签绕过运行包、路径、链接或摘要检查。组件展示也不应使无关样本变成安装前提。

第一步可以复用收集时已有的路径集合，在读取文件计算摘要时核对内容，不需要再遍历一遍。未知二进制仍按无法确认处理。
若后续确需放行不透明数据，先验证生产方能否按整组产物确认它只用作数据，不让用户逐文件维护类型。

这沿用[按交付内容判断的方向](../decisions/261225-derive-installation-targets-from-artifacts.md)，该决策尚未完整对齐。
现有[文件级测试](../../../tests/distribution/delivery-targets.test.ts)明确保护了一些仅凭名字保守拒绝的行为。
改变这些行为时，应以“实际参与解析的包或清单”和“只随包复制的样本”成对替换相关用例，保留原生模块与伪装二进制的反例。

### 不能只改写包的一端

打包逻辑来自执行 `bundle` 的 JR；自解入口却取自 `--jr` 指定构建的 `install.mjs`。独立安装时由实际执行 `--from` 的安装器判断。
两种入口都会复查格式 2 的文件。`--source` 只安装纯 JR，由执行它的[安装器](../../../plugins/delivery/install.ts)重新推导平台。
[应用启动](../../../plugins/delivery/start.ts)核对受管清单、文件和运行包，不再跑后缀表。

按照[归档测试](../../../tests/installation/delivery-archive.test.ts)的方式模拟未来写端：仅把当前 SQL 包的目标从 `1/linux-x64` 换成 `2/any` 并重建压缩归档及摘要，文件和安装器不变。

原包能装；模拟包用当前自解入口、独立 `--from` 和原地升级均报“通用归档包含受限文件：project/schema.sql”。
升级前安装的 1.0.0 文本包清单字节不变，`verifyInstallation` 仍通过。这不是新版安装器实测。

**建议先交付读端，再放开写端。** 仅放宽普通文本判据不要求升格式。新打包器须确认随包入口支持相应判据；无法确认时不生成它读不了的通用包，指出需要更新的构建。
旧格式 1 不追溯放宽，原有格式 2 继续可读。独立旧安装器不会随包更新，须说明适用版本。

若新索引必须被理解才可正确安装，再单独评估协议演进。验收还需混用新旧工具、纯 JR 发行源与离线安装对照，以及同一制品在声明平台上安装和运行。

## #20–#22：谁要求版本，谁选择，谁实际运行？

用 [readDescription](../../../plugins/declarations/artifact.ts) 读取本次构建的单文件根描述，实得 `just-run 0.3.0`；
[执行校验](../../../plugins/sources/release.ts)却固定成 0.1.0。另见[双版本与未选依赖对照](261227-trace-runtime-and-attachment-failures.md#谁提供运行中的-jr-版本)和[宿主草稿](../issue-drafts/261227-identify-jr-host.md)。

- [#20](https://github.com/zxyycom/just-run/issues/20) 源码取宿主清单，制品复用有效构建版本，供自检和执行共用。读锁检查结构和来源，执行前再比较使用方和实际选中依赖的要求。
  保持旧 `runtime` 的精确含义，不自动改锁。普通 Node 函数不需要 JR 版本；执行有要求的清单却无法确认宿主时应停下。
- [#21](https://github.com/zxyycom/just-run/issues/21) 才需要在受管 `jr` 执行项目代码前选版。最近项目的有效宿主锁优先，其次在受信本机安装中按范围选版，均未指定才用全局默认。坏锁不降级、不下载。
  保留 `global-jr` 修复入口。范围与旧精确要求分开；[现有写锁逻辑](../../../plugins/install/install.ts)会重建插件集合，须验证增删插件不会抹掉宿主锁，再定存储位置。
- [#22](https://github.com/zxyycom/just-run/issues/22) 可独立做只读预览，区分声明匹配、冲突、未知和命令移除。
  并存准备候选后，确认再切换，保存旧制品、声明、锁及受管链接前后状态。失败时只恢复仍符合本次写入的部分；有并发差异则保留恢复材料并报告。
  新终端验证两个 JR 命令和短命令。项目选版不切换[共享服务宿主](../decisions/261219-anchor-shared-host-at-global-installation.md)，回退也不恢复业务数据。

## #23、#24：附件可用与动作可托管是两件事

- [#23](https://github.com/zxyycom/just-run/issues/23) 是局部契约缺口。[存储层](../../../plugins/service/state/blobs.ts)已有共同校验点。
  缺失或读完确认损坏表示没有可用副本，HEAD 与 GET 都应为 404；目录占位、权限和读取故障应为 5xx，避免诱发补传。
  由路由映射专属缺件错误，GET 复用已验证句柄，勿先调一次 `has`。来件摘要不符另议。
- [#24](https://github.com/zxyycom/just-run/issues/24) 是交付模块的边界问题。[check](../../../plugins/extensions/object-store/actions.ts) 不需要远端账户，却与 CLI 默认设置共享模块，间接带入变量导入。
  把离线核验移到可独立构建的源模块，清单直接指向它，同步包文件列表。保留槽位、动作名和[托管导入检查](../../../plugins/service/state/files.ts)。
  只选导出不等于隔离依赖；反过来，所有动作逐个构建会重复打包共享依赖。先按依赖不同拆模块，不改变全仓构建默认值。

[HTTP 与制品实测](261227-trace-runtime-and-attachment-failures.md#哪些附件失败可以补传)能区分可补传的损坏与目录占位，也能区分临时独立入口与原模块。
最终应从完整发行件按锁恢复，移开源码，完成安装、预览、接入、缺件失败和重复引用统计。通过平台检查不代表模块可以托管，反之亦然。

## #17、#18：保留不同粒度的证据

- [#17](https://github.com/zxyycom/just-run/issues/17) 是现有投影的信息损失。[快慢帧](../../../plugins/extensions/mihomo/frames.ts)都应独立保留合格的进程名和路径尾名，单个名称异常不丢有效计数和行序。
  区分缺失和类型异常，不能因为快帧省略字段而抹去异常。应用分类和冲突处理归调用方。
  当时的[回退用例](../../../plugins/extensions/mihomo/test/mihomo.test.ts)接受相对路径尾名，直接收紧会改变旧调用的结果。
  后续[保留默认回退，另按需提供两份依据](../decisions/261231-separate-mihomo-process-evidence-from-attribution.md)，后者只从合格的绝对路径取尾名。
- [#18](https://github.com/zxyycom/just-run/issues/18) 是新能力。当前选组或事后快照不能证明单次请求的归属。
  当时建议仅在受信 Node 调用方显式选择时提供发送前核验，证据不唯一则未知；继续还是停止由调用方决定。
  保留[两参数调用](../../../plugins/extensions/mihomo/measure.ts)和 JR 摘要，只用模拟输入验证默认零额外读取、严格拒绝时零业务请求、子超时和父取消的区别。

  后续[另设具名入口核对原连接](../decisions/261231-verify-mihomo-original-connection-before-send.md)，避免旧实现忽略追加的策略。父取消和权限拒绝都须停止，不属于可放行的未知。

## 验证边界

除上述临时构建和安装对照，还运行了以下测试，现有 42 项通过：

```sh
node --test tests/distribution/delivery-targets.test.ts \
  tests/distribution/delivery-bundle.test.ts tests/installation/delivery-archive.test.ts
```

这些测试验证当前行为，不证明建议已实现。未在 Windows 或其他架构运行同一制品，未执行真实网络测量、切换全局安装或发布。
