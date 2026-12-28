# Proposal

本计划处理 [#25](https://github.com/zxyycom/just-run/issues/25)：纯 Node 离线安装包如何按实际运行要求判定可用平台。

## Why

同样的 `SELECT 1;` 换成 `.sql` 或无后缀文件就失去跨平台资格。一个只随包复制的错误样本叫 `jr.yaml`，甚至会阻止本机安装。
[打包和安装对照](../../docs/records/investigations/261227-review-delivery-and-execution-boundaries.md)说明继续补后缀无法解决两种误判。

## Outcome

在支持的目标平台上，仅凭兼容的 Node 和离线包即可安装和启动，无需恢复依赖。新增普通资源格式不必修改 JR，作者也无需逐文件申报类型。

- JR 和应用都声明可移植且无其他限制时，外置 `schema.sql`、`schema.txt`、无后缀文本和构建时内联的同一份 SQL 都应获得 `2/any`，读到的内容一致。
- 仅作样本的损坏 `jr.yaml` 不应阻止安装；真正参与解析的清单仍须校验。已知的运行条件冲突仍阻止不兼容安装。

## Scope

### Intended Change

收集器保留实际引用的清单和本地模块用到的包边界。归档写入、解包和发行源安装按运行条件与文件内容判断，受管检查只解析参与运行的清单。

### Resulting Impacts

应用包要把收集时的判断传给安装器。核对随包入口是否支持，保留原格式的目标含义、已交付归档的读取路径、升级回退与普通 pnpm 制包方式。

## Success Criteria

- 相同普通文本换名、用作资源或内联时，声明齐全且无其他限制的包均为 `2/any`。无声明、子清单否决、原生制品、平台快照、受限依赖、链接和无法确认的内容仍保留平台限制。
- 样本按文件验摘要。参与解析的清单即使改名或兼作资源，也要检查。实际运行包与目标冲突时拒绝安装、启动或升级；升级失败不改变原安装。
- 在 Linux 上用兼容的 Node 离线自解、独立安装、从本地发行源安装和原地升级。复核旧包及旧安装入口，单独说明跨系统运行的证据范围。

## Affected Owners

- Delivery：[收集](../../plugins/delivery/bundle.ts)、[目标判断](../../plugins/delivery/targets.ts)、[归档](../../plugins/delivery/archive.ts)、[目录安装](../../plugins/delivery/docs/directory.md)和[受管检查](../../plugins/delivery/managed.ts)。
- 仓库构建：[独立安装入口](../../scripts/resources.ts)；验证入口见[测试策略](../../docs/testing/strategy.md#维护与复跑)。
