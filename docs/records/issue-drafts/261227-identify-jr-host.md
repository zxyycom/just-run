# JR 的版本要求、启动选择与实际宿主

状态：#20 已落地；#21 已接入受管入口；#22 已支持只换默认版 · 更新：2026-12-30

## 起因与关键对照

[#20](https://github.com/zxyycom/just-run/issues/20) 中，JR 0.3.0 查询要求 `runtime: 0.3.0` 的项目，连 `show` 都报“当前 0.1.0”。
[两版单文件与未选依赖对照](../investigations/261227-trace-runtime-and-attachment-failures.md#谁提供运行中的-jr-版本)表明，更新常量无法覆盖临时定版；只修版本来源，未选依赖仍会阻断调用。删掉比较又会让[不兼容的使用方加载命令](../../../tests/projects/dependency-command.test.ts)。

[两个安装版的对照](../investigations/261228-switch-jr-environments.md#对照三换成两个安装版宿主)表明，显式调用本地入口可以选版，换 `JR_HOME` 不会给同一入口换版。
[共用入口原型](../investigations/261230-dispatch-installed-jr.md)从两个成员的子目录按同一份 pnpm 锁分别启动了 0.3.0 和 0.4.0。直连旧版的短命令不跟随默认值。无锁项目直接声明 `>=0.3.0` 时，仅增加可选版本就改变了选择。

## 结论与去向

### #20：实际宿主能否执行？

[实际宿主在加载前精确核对选中路径](../decisions/261228-check-runtime-against-active-host.md)的 `runtime`。[双制品回归](../../../tests/distribution/runtime-version.integration.ts)中，两版共用一份混合版本锁，都能查询并执行各自的匹配项；冲突项在模块初始化前失败。要求格式错误仍会阻止读锁。

仅凭 `runtime: 0.1.0` 无法判断作者是否为绕过旧错误而填写。按[迁移说明](../../releases/upgrade.md#复核宿主版本要求)在目标版复验后显式调整。

### [#21](https://github.com/zxyycom/just-run/issues/21)：启动前选哪一版？

[受管入口在加载项目前选版](../decisions/261230-select-trusted-jr-before-launch.md)。按成员的 pnpm 锁匹配受信安装，坏锁不回退。无锁且直接声明范围时选本机最高匹配的受信版本。纯 YAML 项目可用默认版或按次指定。准备、试用和核对真实入口见[受管宿主指南](../../../plugins/launcher/docs/managed.md)。

### [#22](https://github.com/zxyycom/just-run/issues/22)：切换后哪些调用会变？

[按实际改动切换和恢复](../decisions/261230-switch-global-jr-by-affected-state.md)：加入候选和切换默认值分别预览和确认。切换或主动回退只换默认引用，固定入口和[共享服务的宿主](../decisions/261219-anchor-shared-host-at-global-installation.md)沿用原安装。

[并发实测](../investigations/261230-managed-switch-isolation.md)发现旧链接已执行新版时，查询仍能读到旧绑定。独占环境的恢复测试不能证明普通部署可以隔离这些读者，换绑、旧链接迁移和改变服务来源的联合操作仍未开放。

### 切换前哪些短命令已经受影响？

[同一版本的两组对照](../investigations/261230-reproduce-global-command-links.md)复现了选错命令和移除后链接残留。两项修复均已在 Linux 隔离环境验证：

- [宿主提供全局分派入口](../decisions/261230-bind-links-to-global-dispatch.md)。普通包两个 bin 新建的短命令都调用全局工具，即使当前项目也导出了可成功执行的 `exec`。旧链接仍固定原入口，按[命令链接说明](../../../plugins/install/docs/commands.md#管理独立命令)核对后重建。
- [按实际目标保护全局写入](../decisions/261230-verify-global-install-targets.md)。显式项目写入指向全局目录时被拒绝。绑定丢失时，接入另一来源也可能让旧脚本按别名执行新工具，因此要[核对原绑定和完整脚本](../../../tests/installation/global-link-ownership.test.ts)。恢复同一来源后，原短命令可再次运行。
