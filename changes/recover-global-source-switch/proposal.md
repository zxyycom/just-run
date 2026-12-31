# Proposal

补齐 [#22](https://github.com/zxyycom/just-run/issues/22) 尚未覆盖的场景：同一全局别名改用另一份发行清单，失败时能恢复原命令。

## Why

[已有交付](https://github.com/zxyycom/just-run/issues/22#issuecomment-8216120365)允许并行准备宿主、预览和回退默认版。已指定来源的全局绑定仍须先移除再启用。若第二次操作失败，第一次撤下的链接和声明不会随之恢复。

## Outcome

使用者能在旧入口可用时准备候选，先看来源、版本、导出和已部署短命令的差异，再显式同意一次换源。失败时恢复原安装状态；若现场被别人改过，则保留他人内容与恢复材料。成功后也能按相同保护反向切回。

## Scope

### Intended Change

只规划安装管理中已明确指定发行源的全局同名绑定。限定指定 Home 和已核对的旧、新来源。对照用户指定项目报告可判断的兼容性；不替换各项目的锁。

### Resulting Impacts

安装命令和程序入口须共用写入保护。预览区分同名异源和导出移除，不能默认接管同名链接。明确对服务下次启动的影响；不重启服务、不迁移业务数据、不改变受管默认版。

## Success Criteria

- 预览不写配置、锁或链接，不运行项目代码。列清版本冲突、匹配、未知、移除的命令及提供方；准备或确认失败时原入口可用。
- 旧链撤下、锁写入和新链创建各阶段失败时核对原文件和命令。并发替换时外来文件不变，可辨认未恢复项和备份。
- 在独立终端对照 A → B → A 的 `jr`、`global-jr`、短命令和实际来源。无关绑定与默认引用不变。

## Affected Owners

[安装管理](../../plugins/install/install.ts)、[声明和锁保存](../../plugins/install/state.ts)、[换源说明](../../plugins/install/docs/releases.md#更换发行源)、[命令链接](../../plugins/install/docs/commands.md)、[全局链接回归](../../tests/installation/global-link-ownership.test.ts)。
