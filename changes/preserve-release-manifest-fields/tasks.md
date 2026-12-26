# Tasks

先改写出路径，再验证读锁、落盘和独立恢复。

## Readiness

- [x] 0.1 [目标规则与锁兼容方案](design.md#intended-change)已区分各交付物；记录了[旧锁目录和旧读者行为](../../docs/records/investigations/261226-manifest-field-loss.md#旧锁的缓存身份)。
- [x] 0.2 已用[独立输入](../../docs/records/investigations/261226-manifest-field-loss.md#构建发行和读锁)复现导出、发行及读锁的三处损失。

## Implementation

- [x] 1.1 修改 `build` 的导出处理与 `publishArtifacts` 的两份清单生成，分开统计可执行入口和保留的数据。
- [x] 1.2 调整 `releaseMetadata`、`locked`、缓存物化与离线还原，逐层隔离声明和锁内部信息。
- [ ] 1.3 核对插件包和仓内发布目标，确保编译路径回填保留同值数据，命令旁的引用形数据保持原样，随版设置可独立读取。更新使用说明，按[记录规则](../../docs/records/README.md)核对决策。

## Verification

- [ ] 2.1 用[隔离目录](../../docs/testing/strategy.md#隔离与证据)对照源码、全量与部分构建、两份发行清单、首装、空缓存按锁恢复、插件包和离线副本。核对合并表中的本地脚本说明和整组挂载，移开源码后核对扩展值、路径和可调用范围。
- [x] 2.2 在[旧锁](../../tests/projects/descriptions.test.ts)和[安装](../../tests/installation/install.test.ts)用例中补验基线缓存、同名字段、嵌套依赖、同版差异、越界和损坏制品。
- [ ] 2.3 运行 `bun run gate --scope distribution --scope installation --scope projects`，记录各目标的实际覆盖。
