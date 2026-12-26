# Tasks

先实现纯匹配，再接按需发现和主线入口，最后验证各交付路径。

## Readiness

- [x] 0.1 已确定[请求、作用域与三态](design.md#intended-change)。用请求展开对照具名组对象：局部上限从 6 改为 4，其余字段保留，与直接给值一致。
- [x] 0.2 已核对 [Manager 只读动作](../../plugins/manager/jr.yaml)、根命令挂载和[随版交付依赖](design.md#resulting-impacts)。

## Implementation

- [x] 1.1 实现逐组判断和结果筛选，输出各条件的依据。以生效对象为输入，不读取动作 Schema。
- [x] 1.2 按选定环境与别名组合配置，接入可见入口定位和版本选择，返回多个可分别点查的候选和本版文档入口。
- [ ] 1.3 接入 Manager 动作、Node、CLI 和随版制品，更新管理查询说明、可运行请求示例与随版资料，复核相关决策。

## Verification

- [x] 2.1 A 在 2K 接 14 张、4K 接 6 张，B 在 4K 接 14 张，C 未声明。查 12 张加 4K 默认只得 B，未知只得 C，全部含 A 的冲突。交换次序并对照累计查询。
- [x] 2.2 同版双别名只把一个上限从 6 改为 4，查 5 张只命中未改者。对照补充、移除、上游其他字段变化及直接传值。
- [x] 2.3 声明 6 张，契约上限 4、外置文件缺失或无效时仍命中 6。用可观测属性和文件访问记录证明未读内联与外置契约；另行提交仍按实际输入校验。
- [x] 2.4 在无本层导出的使用方对照 CLI、请求与 Node。核对关键词、同名异类、多个候选的多份示例及文档，排除私有和未交付入口，验证缺依赖及选源失败。
- [x] 2.5 在隔离的源码、随版工具、发行安装和空缓存恢复目录复验。切换版本，核对候选身份、详情和文档属于同一选择，点查时能识别已变化的项目或入口版本。
- [ ] 2.6 运行 `bun run gate --scope projects --scope installation --scope distribution`，记录专项结果、未覆盖项和决策对齐情况。

## 验收记录

Linux x86_64，Node 26.8.2、Bun 1.4.4、pnpm 11.9.0，临时目录和本地发行源。

- `node --test tests/installation/{matching,search}.test.ts` 覆盖同组判断、条件叠加、三态、别名覆盖和直接传值，以及多份示例和三种说明状态。用 196 组合并、324 组三态输入分别对照独立预期。
- 对照源码、随版 CLI、请求与 Node：双别名只覆盖一处；两个版本构建时只选 `draw`，首装、空缓存按锁恢复、移开源码和发行源后仍可按原版及临时版本查阅对应文档。锁文件不变。
- 入口内联契约属性访问为零。外置契约上限 4、无效或缺失时，声明 6 仍命中，记录的专用契约及模块文件读取均为零。实际提交 4 成功、6 被契约拒绝。
- 源码与构建版的 `search 近似 --in examples/media` 均只返回 `image.duplicates`。笔记用例、Manager 的示例请求、Node 文档代码和安装版说明链接已实跑。
- `bun run gate --scope projects --scope installation --scope distribution` 12 项通过。另执行 `bun run build` 和 `tests/distribution/` 下的 `tool-actions`、`bootstrap`、`build` 集成脚本：安装版查询、本地首装及两轮自构建通过。
