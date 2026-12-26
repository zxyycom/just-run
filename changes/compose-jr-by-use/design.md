# Design

对每种用法分别确认谁选择实现、谁解释数据，以及去掉哪些包不影响结果。

## Context

旧实现 `48ee8d1` 只用作业务对照。沿用[原讨论](../../docs/records/issue-drafts/261226-compose-without-project-model.md)的笔记、编辑器、书目三层实例。

## Goals / Non-Goals

实现[已采用的直接依赖基线](../../docs/development/composition.md)。不以拆包数量、改名或动态导入作为验收。不重写调度内核。

## Decisions

### Intended Change

按选择的字段取数据。命令树由 CLI 解释，动作入口选择模块、校验与执行；调度、设置取值、状态恢复只在需要的入口组合。
管理操作分为依赖、公开入口、按别名执行和声明查看。构建、制包和交付由外层选目标。

### Resulting Impacts

直接调用和动作调用的空串行为必须不同。作用域、引用来源、回调、冲突、版本锁、服务冻结和授权必须保留。
入口专用检查只排除确实无关的错误；完整检查要覆盖未选择的声明。用户命令改变要同步管理动作、帮助和示例。

## Risks / Trade-offs

隔离目录不使用上级清单或全局安装。命令切换前核对脚本和调用方；不对真实数据执行迁移。新旧源码和制品分别核对，不能只测仓库内导入。

## Open Questions

暂无阻塞。若新增跨能力依赖或改变现有锁和原单的语义，先记录最小反例再决策。

## 实施与验收

在 Linux x64 上使用 Node 26.8.2、Bun 1.4.4 和 pnpm 11.9.0。制品、安装目录、服务和锁的试验均用隔离副本。

- **1.1–1.3**：命令直接调用函数，源码和单文件均绕过动作钩子。空串得到 0，换成 `$count` 才拒绝空串并使用键。
  点查和定位文档不展开无关的坏引用，完整读取仍报错。按地址连接的客户端移开服务端、执行层和内核仍可提交和查回执。
- **1.4、1.6**：移除旧包，不保留原两组管理命令。用本地候选单文件核对 `deps` 选中 book、`show` 只列 peek、按来源能查 book.count、`inspect` 可见私有依赖。
  `exec` 与改名后的命令都返回 5，两组旧命令均报找不到。迁移见[脚本与调用方](../../docs/plugins/query.md#迁移旧脚本)。
- **1.5、2.1**：`node tests/projects/capabilities.integration.ts` 检查 52 份清单、138 个公开入口。
  另带 `count transform package` 验证替换回调、源码与包逐层挂载、移开源码后独立运行。构建、制包、离线交付按目标组合，分别核对 Node 库、嵌入运行时、受管升级和随版动作串接。
- **2.2**：无旧包的库外副本两轮自举，CLI、随版动作和 140 项资源一致。
  `node tests/distribution/build.integration.ts` 复验双入口自举通过。`bun run release <隔离目录>` 演练 0.3.0 的安装和升级，三个附件逐一通过摘要核对。
- **锁与托管**：更换依赖锁不自动改变已登记实现，重新登记后新单使用 V2。移开发行源和安装件后冻结恢复，锁文件字节不变。
  旧单缺 V1 时不替换成 V2；补回后原号续查 job-1，重放未重复外发。冻结清单时须包含延迟读取的资源。
- **复核**：完整门禁通过 14/14，决策检查通过。
  [决策](../../docs/records/decisions/261226-compose-capabilities-without-a-project-model.md)已对齐，[依赖图](../../docs/development/composition.md)记录按入口的移除对照和增加依赖的情形。

```sh
bun run gate --all --plugin extensions/magpie --plugin extensions/mihomo --plugin extensions/system-one
bun run decision check
```

独立性针对所选入口，不代表完整制品已裁掉其他入口的代码。未验 Windows、macOS；未修改调度子模块、真实安装或服务，未推送或发布。
