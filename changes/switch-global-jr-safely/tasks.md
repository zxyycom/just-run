# Tasks

`908eda1` 的原计划为 7/19。按[新决策](../../docs/records/decisions/261230-switch-only-default-jr.md)复核后，保留适用的已交付项及原编号。联合迁移需要协调可绕过屏障的读写方，且超出单文件切换目标，相关任务退出范围，未按完成计。其余适用检查并入本轮回归。

## Readiness

- [x] 0.1 核对 #21 已交付的受信安装身份、稳定双入口、独立管理入口、两类修订及[只读选版](../../docs/records/decisions/261230-select-trusted-jr-before-launch.md)。
- [x] 0.2 按[隔离约定](../../docs/testing/strategy.md#隔离与证据)准备两套 Home、独立用户目录、PATH、共享工作区锁和离线存储，预录制品入口和提供方作为对照。

## Implementation

### 基线已交付

- [x] 1.1 `add`、`switch`、`rollback` 共用项目和 Home 的只读预览，分别报告选版、提供方、风险、拟写文件及确认凭据。
- [x] 1.4 有变化时在部署锁内重验；切换与回退只发布带前值和新修订的默认引用。首装中断可重新确认同一身份，只补集合。
- [x] 1.6 已在[管理指南](../../plugins/launcher/docs/managed.md)和[复跑入口](../../docs/testing/entrypoints.md#核对受管入口)交接加入、切换、回退与实际入口核对方法。

### 本轮清理

- [x] 1.7 按[删除范围](design.md#resulting-impacts)移除 Launcher 和 Paths 的实验屏障、跨范围锁、事务日志、恢复代码及专用导出和测试。删除 `status` 的 `pending`、`transaction`；保留部署锁、快照和两类修订重验。
- [x] 1.8 同步管理输出示例、中断核查、首装续办和复跑说明。核对 Home、插件、链接及服务各自的管理入口，消除对联合迁移、实验字段和已删测试的依赖。

## Verification

### 基线已验证

- [x] 2.2 用两套 Home、四个项目和实际制品核对提供方、版本与真实入口；固定集合切换再回退，只有默认引用变化。
- [x] 2.9 核对当时的门禁选测和离线制品专项，见[基线证据](#基线证据)。结果仅覆盖清理前的实现。

### 本轮回归与交接

- [x] 2.10 复验[预览发布](../../tests/installation/managed-plan.test.ts)：空 Home、取消和无差异零写；读中替换输入、确认前改项目、Home、共享锁或修订，旧凭据均不能发布。持有部署锁时预览可读、竞争发布失败。首装残留换目标或重放旧凭据失败，同目标新确认只补集合。
- [x] 2.11 按[受管专项](../../docs/testing/entrypoints.md#核对受管入口)离线核对试用、加入、切换和回退。复现下列选版差异，比较实际入口、提供方和文件原文。核对 `status` 不含两个退役字段，引用损坏仍可独立诊断；分派和预览不依赖实验标记。
- [x] 2.12 对照[成功标准](proposal.md#success-criteria)与[知识交接](../../docs/records/README.md#交付前反查)，核对新决策、领域文档、调查和测试入口一致。记录本轮命令、平台、退出状态、清理及未覆盖项，分列源码、制品与隔离部署证据。

## 基线证据

2026-12-30，`cc94fe4` 验收记录，Linux x86_64（WSL2），Node.js 26.8.2、Bun 1.4.4、pnpm 11.9.0。未改真实部署，未测 Windows；隔离实例已停，临时根已清理。

- 源码：当时 `bun run gate --low-memory` 12/12 通过，跳过声明文件内部。共享一份锁的 1、12 个成员在同一轮读取要求时均只解析一次；确认另起一轮重验。
- 制品与隔离部署：[五包专项](../../tests/distribution/managed-host.integration.ts)退出 0。A、B 共用锁，分别选 0.2.0、0.3.0；无锁的 C 只在确认加入后从 0.2.7 改选 0.2.8。切换再回退时，D、受管全局入口和跟随链接按 0.4.0 → 0.3.0 → 0.4.0 换版；A、B、C 和固定链接不变。集合、入口、声明、锁和链接字节不变，默认修订更新，旧确认失效。

## 本轮验收

2026-12-30，`95ad577`，Linux x86_64（WSL2），Node.js 26.8.2、Bun 1.4.4、pnpm 11.9.0。对照基线及 #21 的选版、安装身份和修订规则复核，新增范围与[决策](../../docs/records/decisions/261230-switch-only-default-jr.md)一致。

- 源码：`node --test tests/installation/managed-plan.test.ts tests/installation/host-selection.test.ts` 9/9 通过。略过项目独选宿主的重验、回退时原样重写 Home 锁，两项变异都被检出。临时探针观察到切换和回退各一次原子替换，目标均为 `default.json`。
- 门禁：`bun run gate --low-memory` 串行 12/12 通过，含类型、链接、项目、安装、分发和服务，跳过声明文件内部。限 2 核，Node 老生代上限 448 MiB，进程组 RSS 采样峰值约 828 MiB。
- 制品：`bun run build:node` 和 `pnpm pack` 生成 0.2.0、0.2.7、0.2.8、0.3.0、0.4.0 五个包。`bun run build:managed` 后用 pnpm 离线安装生产依赖，均退出 0。
- 隔离部署：`node tests/distribution/managed-host.integration.ts <部署目录> <包目录>` 退出 0。两套 Home、四个项目复现基线选版和链接差异，预览、切换与回退均保留集合、入口、声明、锁和链接原文。
- 故障核查：另用两版实包试用、加入、切换再回退。部署和 Home 内同名实验标记原样保留；`status` 无退役字段。损坏默认引用时退出 1，指明文件并核验两份安装；还原后退出 0。源码探针另验集合损坏。
- 交接：独立审核未发现阻断项。实验文件与隔离根已清理。未运行 Windows 或 GitHub Actions 验收，未改真实安装或服务。安装管理的[并发交错](../../docs/records/investigations/261230-managed-switch-isolation.md)仍由该领域另行处理。
