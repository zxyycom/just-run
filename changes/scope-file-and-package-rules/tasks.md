# Tasks

按[推进顺序第 4 项](../../docs/records/issue-drafts/261227-review-plugin-responsibilities.md)接续基础值和输入调整。各项勾选前按[项目知识维护](../../docs/records/README.md#交付前反查)交接用法和长期取舍。

## Readiness

- [ ] 0.1 复核第 2 项确定的 `text` 等入口和第 3 项调整后的 Service、Inputs。用 pnpm 和 Settings 对照名称语义、生产依赖和实际加载，选定共用判定的位置。

## Implementation

- [ ] 1.1 让 Paths 只报告锁目标与原因。Service 区分状态独占和启动竞争，pnpm 解释工作区冲突。保持失败释放、启动取消和回滚时的持锁范围。
- [ ] 1.2 共用包名判定，保留原入口和字段定位。同步导出、依赖与包锁，移除 pnpm 仅为验名维护的 Sources 链接；Settings 独立校验仍无需选源。
- [ ] 1.3 复核受影响插件的[清单和使用说明](../../docs/records/decisions/261227-describe-every-core-plugin.md)。说明 Paths 按路径互斥，而非锁住整个目录。同步变化的[入口依赖](../../docs/architecture/dependencies.md)。

## Verification

- [ ] 2.1 按[独立消费](../../docs/development/setup.md#单独消费源码入口)分包恢复并核对链接。仓库外不带 Sources 也能用 Paths 和 pnpm；单验名不加载 DSL、选源或缓存。
- [ ] 2.2 分进程复跑公开文件操作。对照根与同前缀的相邻目录、缺失文件与目录、相对 HTTPS 引用与 HTTP。字节流换分块后摘要、字节数和副本相同，等长改一字节摘要不同。
- [ ] 2.3 对照[包绑定](../../tests/installation/package-project.test.ts)、[设置校验](../../tests/projects/settings-boundary.test.ts)和随版包安装的验名结果。核对报错字段和 `withPnpm` 成功才调用 `apply`。

  含 `packages/bundled.json` 的资源目录用非冻结 `install`。
  验名接受 `@lab/stamp` 和 214 个 `a`，拒绝 215 个、`../stamp`、`stamp@1`、`trailing.` 和 `@lab/CON.txt`。

- [ ] 2.4 单独恢复 Sources，复跑[可选包](../../tests/projects/optional-package.test.ts)和[发行浏览](../../tests/installation/browse-sources.test.ts)。可选包缺席可跳过，显式选择、断链或包名不符仍失败；换源不能沿用原锁。
- [ ] 2.5 用[存储测试](../../tests/scheduling/store.test.ts)区分锁错误与状态冲突。解锁后可重取；父路径为普通文件时不报占用。按[隔离要求](../../docs/testing/strategy.md#隔离与证据)对照两处调用。

  - `node tests/service/service.integration.ts`：并发首启得到同一实例。
  - 离线运行 `node tests/installation/pnpm.integration.ts`：跨成员争锁只提示工作区冲突，原因链无调度器建议。兄弟项目不变，回滚还原锁和模块。

- [ ] 2.6 运行 `bun run gate`，按选测补验[输入交接](../../tests/execution/inputs-invocation.test.ts)、构建与 [Settings 制品](../../tests/integrations/settings-package.test.ts)。记录平台、实际结果与未覆盖项。

  用 `node --test tests/installation/bundled-packages.integration.ts` 复验随版来源。
