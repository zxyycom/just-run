# Tasks

在[核心职责调整](../../docs/records/issue-drafts/261227-review-plugin-responsibilities.md)后验收默认组合，先测独立入口，再验实际制品。

## Readiness

- [ ] 0.1 核对前序插件的公开入口、包关系和说明。列出 Launcher 为 Manager 配齐的实现，以及 Distribution 对构建和离线交付分别增加的依赖。

## Implementation

- [ ] 1.1 在隔离副本逐项对照普通查询与完整分派、普通构建与离线打包。按结果处理缺失或冗余的依赖、转发、锁和映射，记录保留依据。
- [ ] 1.2 同步受影响的插件说明与装配文档；复核选测路径，只补充能区分错误组合的检查。

## Verification

- [ ] 2.1 在隔离环境验证查询和普通构建的生产依赖，对照移走实现前后的调用结果。

  ```sh
  node --test tests/installation/manager-independent.test.ts tests/distribution/independent-build.test.ts
  ```

- [ ] 2.2 运行 `node tests/distribution/root-manifest.integration.ts`，再按[构建演练](../../docs/development/build.md)完成两轮自举，核对两种命令环境。
- [ ] 2.3 检查随版动作与离线应用。将 `tools` 和 `app` 分别设为两份独占的完整构建目录的绝对路径，在临时环境核对安装结果。

  ```sh
  node tests/distribution/tool-actions.integration.ts "$tools"
  node tests/distribution/project-delivery.integration.ts "$app"
  ```

- [ ] 2.4 运行 `bun run gate --all`；核对调用、安装、制品三类证据和未覆盖范围，完成用法与长期取舍交接。
