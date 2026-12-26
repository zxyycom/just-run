# Tasks

先处理数据与引用，再接入调用方，最后对照局部读取和全检。

## Readiness

- [x] 0.1 已[核对读取路径](design.md#intended-change)、复现动作附加值被展开，基线[清单展开测试](../../tests/projects/manifest-dsl.test.ts)通过。

## Implementation

- [x] 1.1 在入口延迟取值时传递子选择，保留普通值和原有引用行为，复用来源、缓存、判环与预算。
- [x] 1.2 按用途调整调用点，复验 `exec --from` 在其他绑定缺契约时的命令分派。核对完整交付声明和引用收集，更新清单读取说明及相关决策。

## Verification

- [x] 2.1 对照顶层与动作内同名数据、额度、命令名、内外置 Schema 和真实跨文件引用，检查结果、来源与实际读取集合。
- [x] 2.2 用坏的未选定义、选中循环、越界和超预算区分点查与全检。运行 `bun run gate --scope projects --scope execution --scope distribution`。

## 验收记录

- Linux x86_64，Node 26.8.2，Bun 1.4.4。清单、引用、请求与构建等 57 项定向测试通过。摘要契约 getter 访问 0 次；选中该字段后取值两次只访问 1 次。
- 在使用方给未调用的模块加上缺失的契约片段，`exec --from` 从报缺文件恢复为正常转交。单独运行 `node --test tests/installation/manager-independent.test.ts` 通过 3 项。
- 在 `plugins/dsl` 运行 README 示例，枚举 4 个动作，点查只得到 `count` 的说明。补充[数据解释边界](../../docs/records/decisions/261218-respect-data-boundaries-in-manifests.md)。
- `bun run gate --scope projects --scope execution --scope distribution` 在独立快照上通过 12/12 项。
