# Design

以两组只差一步的操作核对依赖，再用脱离源码的制品验证默认组合。

## Context

[启动器清单](../../plugins/launcher/package.json)声明了 Build、Install 和 Settings，Manager 将它们列为可选同伴依赖。
[Distribution](../../plugins/distribution/jr.yaml)挂载 Build 的命令，增加 `bundle`，通过[本地转导出](../../plugins/distribution/actions.ts)提供部分动作。
完整安装目录的 `plugins/build/jr.yaml` 来自 Distribution，由[资源准备](../../scripts/resources.ts)映射。

## Goals / Non-Goals

保留独立使用的低成本和默认组合的完整性。按[实际使用入口](../../docs/architecture/dependencies.md)判断保留或删减，目录数量和转发代码行数不作为指标。

## Decisions

### Intended Change

1. 对照 Manager 查询与 Launcher 分派。先按生产声明恢复，再移去一项可疑依赖，检查实际解析到的包、受影响的操作和缺项提示。由完整组合提供需要的可选实现。
2. 对照普通 Build 和含 `bundle` 的 Distribution。核对每个转发是否承担动作声明、模块路径定位或资源编译要求。能用现有公开入口直连并保持上述结果时才简化。
3. 对照源码和制品的 `jr`、`global-jr`。用同一宿主配置验证最近项目、全局默认树和本地缺命令的区别。

### Resulting Impacts

- 修正发现的声明缺口和多余前提，复查可选链接的真实目标及锁；把保留理由交给[装配说明](../../docs/architecture/assembly.md)。已有检查足够时直接复跑。
- [工具动作编译](../../scripts/tool-actions.ts)按提供方清单定位模块。移动实现后仍须从公开入口构建，安装版能按原名查询和使用动作。
- 使用临时 HOME、JR_HOME 和独占构建目录，本地发行源仅用于隔离验收。

## Risks / Trade-offs

延迟加载只说明本次未用，不能据此删掉完整组合依赖。若两种入口原已独立，交付可复核的对照与说明即可。保留默认组合，避免把装配工作推回所有调用方。

## Open Questions

无。

## 验收记录

Linux x64、Node 24.18.0 / 26.8.2、Bun 1.4.4、pnpm 11.9.0。按[入口独立性](../../docs/records/decisions/261226-verify-independence-per-entry.md)保留默认组合及原转导。

- **生产依赖**：独占目录按锁恢复，逐一移走再恢复。Manager 独立查询成功，独立脚本退出 23；补齐后结构化命令和作者请求都输出 5。
  移走 Local、Build、Install、Settings 各自中断对应调用。声明和可选链接在实际发起导入的包核对。
- **构建分工**：普通脚本构建无需 Delivery 或内核。Distribution 内置打包需要 Delivery；接管请求需要 Local。
  移走 actions.ts 后四项转导均无法按清单目录定位；保留对 Build 公开入口的复用。对照笔记命令树，缺同版内核源码时默认运行时构建失败，补齐后 count 输出 11。
- **入口与自举**：`node --test tests/installation/manager-independent.test.ts tests/distribution/independent-build.test.ts` 5 项全过。
  `node tests/distribution/root-manifest.integration.ts` 和 `node tests/distribution/build.integration.ts` 通过，覆盖最近项目、全局树、两轮自举和移走源码后的工具。
- **制品**：`bun run build` 输出到两个新目录。分别执行 `node tests/distribution/tool-actions.integration.ts` 和 `node tests/distribution/project-delivery.integration.ts`。
  前者验证安装版工具串接、失败停止和独立入口；后者在同机两处安装，核对查词、覆盖撤销、升级和损坏拒绝。
  打包端使用独立 pnpm 存储副本，锁定依赖的元数据由本地缓存经只读回环提供。接收端使用空 PATH。未访问部署服务。
- **门禁与交接**：`bun run gate --all` 12 项通过，0 项未选或不可用。优化后复验输入、服务、Runtime、事件的源码和制品、离线包和随版工具。
  说明见[根装配](../../docs/architecture/assembly.md)及[七项取舍](../../docs/records/issue-drafts/261227-review-plugin-responsibilities.md)。未验证 Windows、macOS 或实际部署。
