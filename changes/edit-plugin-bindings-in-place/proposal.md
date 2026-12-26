# Proposal

让管理工具更新依赖时，只改目标引用并保留使用方配置。

## Why

首次 [`use` 已声明的本地发行清单](../../docs/records/investigations/261226-manifest-field-loss.md#依赖路径)时，路径仅少了前缀 `./`，原绑定的附加字段却消失了。

## Outcome

同一依赖的路径、来源或版本按操作更新，其他配置与别名保持原意。无法安全修改时，诊断指出需要手改的声明。

## Scope

### Intended Change

修改 `manifestState.render` 对现有 YAML 节点的编辑和替换。覆盖新增、同源更新、明确转换和删除。

### Resulting Impacts

保留选源校验、共享定义保护、清单和锁的保存与恢复顺序。离线交付也使用同一个编辑器。

## Success Criteria

- 同源更新保留绑定的附加数据、`dev` 和无关注释。无变化时原文逐字不变。
- 添加或移除只影响目标别名；转换后引用可重新解析，不残留原类型的专属字段。
- 校验失败时不写入；写锁失败时恢复原声明，遇到并发修改时报告冲突。

## Affected Owners

[清单编辑](../../plugins/install/state.ts)、[发行管理](../../plugins/install/install.ts)、[包管理](../../plugins/install/package.ts)、[离线改写](../../plugins/delivery/releases.ts)和[依赖用法](../../plugins/install/docs/dependencies.md)。
