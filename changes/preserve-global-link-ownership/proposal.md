# Proposal

本计划修复显式项目写入误改全局环境、遗留短命令无法安全撤销的问题。

## Why

[移除对照](../../docs/records/investigations/261230-reproduce-global-command-links.md)中，CLI 拒绝 `--in` 指向全局目录，公开的 `@just-run/install` 却接受同一清单。
移除 `stamp` 后声明消失，链接既不能运行也不能撤销。重新接入原源码后原链接又能运行，正常全局移除才将两者一起清掉。

## Outcome

从 CLI、管理动作或 Node 操作，显式项目写入都不能落到全局。全局变更同步维护受影响的声明、锁和受管链接；短命令失效后，用户能按归属证据撤销或得到保留现场的恢复步骤。

## Scope

### Intended Change

由 Install 在副作用前核实使用方真实目录及同根写入目标。分开判断当前能否执行和原链接能否撤销，复用现有声明、锁、缓存和完整启动文件。

### Resulting Impacts

直接传全局清单的 Node 调用方须在确认授权后改用全局操作。同步项目与全局的调用说明、旧链接恢复方法和失败回滚检查。新链接选入口、宿主选版和跨操作迁移分别由其他计划承担。

## Success Criteria

1. 显式清单、目录别名及同根异名清单均不能绕过保护。拒绝时没有写入；独立项目仍能管理同名依赖。
2. 全局 `remove` 只清理目标绑定、对应锁项和归属可证的链接；`unlink` 只撤指定链接。失败后核实恢复结果，外部改动不被覆盖。
3. 来源缺失但归属可证的现行和旧格式链接仍可撤销。证据不足时指出路径、缺项与恢复办法；同名、能运行或含 JR 标记都不足以认领文件。

## Affected Owners

- [Install 的 Node 契约](../../plugins/install/README.md)、[依赖管理](../../plugins/install/docs/dependencies.md)和[命令链接](../../plugins/install/docs/commands.md)：写入、撤销与恢复。
- [Manager](../../plugins/manager/README.md#指定写入目标)与[操作范围](../../docs/composition/tools.md#选择操作范围)：核对调用意图和错误传播。
- [安装与查询验证](../../docs/testing/entrypoints.md#从安装到查询)：公开入口、文件变化和失败恢复的对照。
