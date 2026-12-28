# 谁能回答这次实际运行的是哪一版 JR？

状态：#20 的校验规则已确定，#21、#22 仍在讨论 · 更新：2026-12-28

## 起因

[#20](https://github.com/zxyycom/just-run/issues/20) 中，JR 0.3.0 查询要求 `runtime: 0.3.0` 的项目，连 `show` 都报“当前 0.1.0”。
另两项诉求是按项目选版和安全切换全局默认版。三者都要分清**项目要求哪一版、准备使用哪一版、实际运行哪一版**。

## 思路怎么变了

[两版单文件与未选依赖对照](../investigations/261227-trace-runtime-and-attachment-failures.md#谁提供运行中的-jr-版本)排除了两种小修：更新常量不能覆盖临时定版；只修正版本来源，仍会让未选依赖阻断调用。
直接删除比较又会让[不兼容的使用方加载命令](../../../tests/projects/dependency-command.test.ts)。

## #20 的结论与去向

采用[按实际宿主检查选中路径](../decisions/261228-check-runtime-against-active-host.md)。[双制品回归](../../../tests/distribution/runtime-version.integration.ts)让两版 JR 共用一份混合版本锁：两版都能查询，分别执行匹配项，冲突项在模块初始化前失败。要求格式有误仍会阻止读锁。

仅凭 `runtime: 0.1.0` 无法判断作者是否为绕过旧错误而填写。按[旧声明迁移](../../releases/upgrade.md#复核宿主版本要求)在目标版复验后显式调整。

## 选版和切换还要回答什么？

[两个项目分别安装 JR 的对照](../investigations/261228-switch-jr-environments.md#对照三换成两个安装版宿主)验证了显式指定本地入口的用法。换 `JR_HOME` 不会给同一入口换版，切换项目也不应改变[共享服务的宿主](../decisions/261219-anchor-shared-host-at-global-installation.md)。

- [#21](https://github.com/zxyycom/just-run/issues/21) · `select-project-jr`：哪些场景仍需在子目录直接输入 `jr` 自动选版？怎样核对受信安装而不重复锁定 pnpm 已选的宿主？
- [#22](https://github.com/zxyycom/just-run/issues/22) · `switch-global-jr-safely`：永久更换默认版前，如何预览影响、区分 pnpm 与 JR 管理的文件，并在换绑或创建命令链接失败时恢复？
