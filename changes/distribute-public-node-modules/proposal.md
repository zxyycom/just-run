# Proposal

这份临时计划以 [zxyycom/just-run#30](https://github.com/zxyycom/just-run/issues/30) 的图片命令和应用内 Hook 为验收场景，打通三个 Node 包的分发与恢复。

## Why

全局 JR 能运行批处理，却不能代替应用进程内的模块。作者能[制包](../../plugins/build/docs/package.md)，下游换机时仍要自行检出 JR、构建、找齐声明和 SQL，或在消费仓库保存一份产物。升级时容易混版。

## Outcome

有受信原件和可按锁取得的依赖时，下游凭项目声明、锁和来源校验信息，就能在没有 JR 的干净项目恢复指定的 Settings、Object Store 全参数入口和 Metrics。
项目能通过类型检查，部署内容搬移后能离线运行，升级后还能按原记录恢复旧版。

## Scope

### Intended Change

按[公开模块分发责任](../../docs/records/decisions/261231-distribute-public-node-modules.md)，由 Release JR 云端构建并随同一候选验收三份可选的独立 `.tgz`。
提供从受信来源选版、核验原件、在项目内按锁恢复、部署和回退的说明。

### Resulting Impacts

- Settings 与 JR 同版，Metrics 和 Object Store 各自定版。首版 `@just-run/object-store-access` 只提供 `access`，沿用 Object Store 版本。
- 同步[七文件契约](design.md#七文件候选)、摘要、验收脚本和工作流交接。保留已有插件入口、JR 离线安装与随版 Settings。
- 按[云端验收边界](../../docs/records/decisions/261231-limit-jr-cloud-checks-to-linux.md)，预演和正式发行都只在 Linux 做构建、基础门禁和制品核验。移除 Windows 作业和专用换源脚本。
- 分发不等于默认安装，不扩展到所有插件、npm 发布、全局升级或业务部署。示例验收不使用真实凭据，不向对象存储上传文件。

## Success Criteria

1. **本仓交付**：候选恰含原三件、三个可独立安装的包和一份覆盖六件的摘要清单。核实包名、版本、类型、依赖和资源；缺件、多件、混版、换件或验收失败都不能交出候选。原三件仍通过验收。
   本地核对[工作流](design.md#本仓和工作流验收)只有 Linux 作业：预演不发布；仅新建版本标签可进入发布，按唯一制品 ID 和原清单摘要核验同批七件。
2. **换机恢复**：仓库外空项目只用公开说明、消费声明与锁、可信来源及校验信息，冷恢复并严格检查 TypeScript、编译成功。无需 JR 源码、全局安装、手写声明或已缓存的 JR 包。
3. **搬移运行**：在另一空目录，仅用 Node 和部署内容读回合成设置，识别 PNG、核对目标、经包内 SQL 读取已确认对象的模拟链接，并从临时 SQLite 读回一条统计。换机重跑结果一致。
4. **版本可证**：核对原件摘要、锁和实际加载的版本，用两批可区分的包完成 A → B → A。坏件不能替换 A，回退用 A 的原声明、原锁和已核验旧件。

以上是本仓交付验收。[一次 Linux 云端预演](tasks.md#最终提交后的交接)由主代理在最终主线提交后另验，不能作为该提交已完成的证据。
本次不创建标签或正式发版。本地候选通过不代表 #30 已有可长期取得的正式件。下游实际取件、部署和 #22 的使用者反馈不作为本计划的验收条件。

## Affected Owners

- **模块契约**：[Settings](../../plugins/settings/docs/development.md#从-node-调用)、[Object Store](../../plugins/extensions/object-store/docs/integration.md)、[Metrics](../../plugins/extensions/metrics/README.md)。
- **构建与发行**：[制包](../../plugins/build/docs/package.md)、[版本联动](../../requests/release.yaml)、[候选组装](../../scripts/release.ts)、[Release JR](../../.github/workflows/release.yml)。
- **说明**：[用户入口](../../README.md)、[取件与恢复](../../docs/composition/node-modules.md)、[随版资料](../../scripts/guides.ts)、[发行指南](../../docs/development/releasing.md)。
- **验证**：[附件验收](../../tests/distribution/release-assets.integration.ts)、[消费专项](../../tests/distribution/public-modules.integration.ts)与[插件专项](../../docs/testing/integrations.md)。
