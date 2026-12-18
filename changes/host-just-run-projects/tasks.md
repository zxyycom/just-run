# Tasks

按[开工基线](resources/baseline.md)和[目标用例](resources/acceptance.md)验证服务、受信绑定与调度器的交接，实际结果见[验收记录](resources/verification.md)。

## Readiness

- [x] 0.1 复核[两个客户端](resources/baseline.md#两个项目与一个服务)的共享范围、终端输出和现有客户端返回值，核准[提交与返回契约](design.md#intended-change)及首个对照用例。
- [x] 0.2 复现[项目注册差异](resources/baseline.md#选源与恢复)，核对同版切换、失配隔离、稳定身份与恢复边界。复跑直接包、插件包及两版托管工作流。
- [x] 0.3 复核[触发与查重](resources/baseline.md#触发与查重)，确认调度器固定版本、上游职责与未交付项，区分在途占用和累计消耗。
- [x] 0.4 核对[成功标准](proposal.md#success-criteria)与任务覆盖：独立使用对应 1.6、2.4；一次提交对应 1.1、2.1；版本切换对应 1.2–1.3、2.2；持续运行对应 1.4–1.5、2.3。逐项检查失败用例和上游依赖顺序。

## Implementation

- [x] 1.1 将[两个客户端的用例](resources/acceptance.md#一次提交与两个客户端)写成回环工作流，先复现缺少结构化入口，再在 [jr-service](../../plugins/just-run/service/jr.yaml) 实现提交与查询动作、参数和结果约束。复用现有客户端，保留 CLI 兼容。
- [x] 1.2 扩展[受信绑定](../../src/catalog.ts)，复用本地项目解析，按声明选取源码、安装包与发行项目的公开入口。覆盖组合依赖、签名、资源及授权边界。
- [x] 1.3 实现显式重载、绑定身份隔离和[原批次恢复](resources/acceptance.md#绑定与切换)。验证候选再切换，保存失败停止派发。补齐旧快照读取和失配恢复。
- [x] 1.4 对照[调度器交接](resources/acceptance.md#调度器交接)，在调度器项目独立交付并验证触发能力。JR 核对[子模块来源](../../.gitmodules)与可取得的上游提交，再更新固定依赖。缺少上游交付时停在集成前，不以本地替身通过验收。
- [x] 1.5 在服务项目解释规则、验证启用范围并接入驱动。贯通状态观测、策略时间、暂停、稳定提交身份、保存、恢复和关闭，复用现有准入与执行流程。
- [x] 1.6 通过[构建入口](../../scripts/resources.ts)交付可引用的服务客户端项目、使用方示例与本机说明。按已验证行为更新 README、Skill、动作与托管契约、帮助和交付说明。

## Verification

- [x] 2.1 独立使用方按[调用用例](resources/acceptance.md#一次提交与两个客户端)验证两种返回、断线续查、任务失败与调用失败的区别、原命令输出和实际执行次数。
- [x] 2.2 对照[绑定与切换](resources/acceptance.md#绑定与切换)，验证同版修改、移走作者目录、同名冲突、缺件隔离、旧快照和回退。核对实际加载的版本和外发次数。
- [x] 2.3 在确定的上游版本复跑全部[时间与状态轨迹](resources/acceptance.md#调度器交接)及[宿主联验](resources/acceptance.md#宿主联验)。记录重启与清理前后的触发次数、额度、业务调用及回执。
- [x] 2.4 复跑[八项基线](resources/baseline.md#回归入口)、`pnpm run check`、[两轮构建与首装](../../docs/development.md#维护与复跑)。移开作者目录，仅凭随版说明完成接入、换回调和跨项目调用。
- [x] 2.5 按编码规范、Test Design 和 ai-ready-docs 复核改动。对照[设计记录](../../docs/records.md)核查已落实范围、未采用方案与理由；只有完整兑现后才更新对齐状态。
