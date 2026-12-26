# Tasks

先改写出路径，再验证读锁、落盘和独立恢复。

## Readiness

- [x] 0.1 [目标规则与锁兼容方案](design.md#intended-change)已区分各交付物；记录了[旧锁目录和旧读者行为](../../docs/records/investigations/261226-manifest-field-loss.md#旧锁的缓存身份)。
- [x] 0.2 已用[独立输入](../../docs/records/investigations/261226-manifest-field-loss.md#构建发行和读锁)复现导出、发行及读锁的三处损失。

## Implementation

- [x] 1.1 修改 `build` 的导出处理与 `publishArtifacts` 的两份清单生成，分开统计可执行入口和保留的数据。
- [x] 1.2 调整 `releaseMetadata`、`locked`、缓存物化与离线还原，逐层隔离声明和锁内部信息。
- [x] 1.3 核对插件包和仓内发布目标，确保编译路径回填保留同值数据，命令旁的引用形数据保持原样，随版设置可独立读取。更新使用说明，按[记录规则](../../docs/records/README.md)核对决策。

## Verification

- [x] 2.1 用[隔离目录](../../docs/testing/strategy.md#隔离与证据)对照源码、全量与部分构建、两份发行清单、首装、空缓存按锁恢复、插件包和离线副本。核对合并表中的本地脚本说明和整组挂载，移开源码后核对扩展值、路径和可调用范围。
- [x] 2.2 在[旧锁](../../tests/projects/descriptions.test.ts)和[安装](../../tests/installation/install.test.ts)用例中补验基线缓存、同名字段、嵌套依赖、同版差异、越界和损坏制品。
- [x] 2.3 运行 `bun run gate --scope distribution --scope installation --scope projects`，记录各目标的实际覆盖。

## 验收记录

Linux x86_64，Node 26.8.2、Bun 1.4.4、pnpm 11.9.0；隔离 HOME、JR_HOME 与本地发行源。

- `527d54c`：51 项定向检查通过。全量和部分构建、索引与版本清单、三级依赖首装、空缓存按锁恢复和离线副本均保留同名及嵌套字段；审阅 60 份仓内清单和根项目交付目标。用 `cc67cfa` 写出的锁和缓存移走源码、发行源后，`deps`、`show` 与原版相同，真实动作可用，锁字节与缓存文件修改时间未变。
- `02541f8` 和 `f44bfab`：分别复验两类随版提供方在没有作者目录时的外置设置和默认标识，以及命令旁引用形数据。54 项 DSL 邻接检查通过。
- 合并表中的脚本在全量、部分构建与安装后均保留原说明和扩展数据。只选 `one` 后，移走源码，直接与嵌套整组挂载的包均只列出并可执行 `one`，`two` 被拒绝。签名命令保留原路径和说明。
- `bun run gate --scope distribution --scope installation --scope projects` 各轮所选项均通过，合并表补修后 7 项通过、5 项未选。另实跑 `tests/distribution/` 下的 `artifact-build`、`release`、`dev-binding-build`、`package-policy`、`plugin-package` 等集成脚本。已复核字段保留决策与旧版兼容说明。
