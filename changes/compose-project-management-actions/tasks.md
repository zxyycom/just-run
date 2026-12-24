# Tasks

先核对交付边界，再实现并从调用项目验收。

## Readiness

- [x] 0.1 确认命令转发和业务调用的区别，检查全局目标、路径别名、命令链接和测试隔离边界。

## Implementation

- [x] 1.1 提供结构化写操作和查询，验证必填目标及链接作用域，区分纯查询与取件。
- [x] 1.2 调整 CLI 适配、错误传播、帮助和使用文档。

## Verification

- [x] 2.1 在两个临时项目验证接入、移除、查询、异常中止与 CLI 对照，检查实际写入和调用次数。
- [x] 2.2 验证全局启用和链接相互独立，临时 profile 的预览、重复应用、撤销及冲突保留。
- [x] 2.3 复核相关回归检查与长期决策，记录验证条件、证据和未覆盖范围。

## Evidence

Linux x86_64，Node 26.8.2、Bun 1.4.4、pnpm 11.9.0。隔离用户目录与 `JR_HOME`，使用本地依赖。`bun run gate --all` 12/12 通过，七文件 `node --test` 专项 65/65 通过，`bun run decision check` 通过。未验证 Windows 或真实双机。

- `node --test tests/installation/{management-actions,setup}.test.ts` 随七文件专项运行。两个临时项目只改指定方；按返回别名读取详情。父动作能读取普通 `{exitCode: 1}` 值，管理异常则在写入后继标记前停止。显式项目与全局路径别名冲突时拒写。
- `node tests/installation/environment.integration.ts`、`node tests/installation/manage-tools.integration.ts` 和 `node tests/installation/bundled-packages.integration.ts` 通过。全局启用与链接分开；定向接入不修改另一工具的旧链接。临时 profile 预览无写入，重复应用后撤销保留用户内容。
- 契约见[管理动作](../../docs/installation/start.md#在请求中组合管理动作)和[链接](../../docs/installation/commands.md#管理独立命令)。未改真实用户 PATH、服务或全局安装。
