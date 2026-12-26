# 验证外部工具与可选项目

[文档导航](../document-navigation.md) · [复跑入口](strategy.md#维护与复跑) · [隔离与证据](strategy.md#隔离与证据)

在 JR 根目录用 `bun run gate --scope integrations` 补验媒体输入和对象存储的隔离测试。验证实际工具时，按下列场景准备受信的程序和合成输入。

## 独立插件与统计库

按[源码准备](../development/setup.md#维护独立插件)点名准备插件。以下检查使用合成数据，不能代替真实服务验收。

| 对象 | 验证入口与观察点 |
| --- | --- |
| [Mihomo](../../plugins/extensions/mihomo/README.md) | `bun run gate --plugin extensions/mihomo` 检查只读摘要、观测与测量边界；另用 [`node plugins/extensions/mihomo/test/mihomo.integration.ts`](../../plugins/extensions/mihomo/test/mihomo.integration.ts) 验证同包的 JR 入口及 Node 导入和类型，需 Bun、pnpm 11.9.0 和 tar。 |
| [Magpie](../../plugins/extensions/magpie/README.md) | `bun run gate --plugin extensions/magpie` 检查发现、账户选择、缓存命中后目标变动和不重放。 |
| [System One](../../plugins/extensions/system-one/README.md) | `bun run gate --plugin extensions/system-one` 检查预检、替换通道与统计故障。制品用下述消费联验复跑，或按[离线组合示例](../../plugins/extensions/system-one/examples/system-one-composition.md)手动接入。 |
| [Metrics](../../plugins/extensions/metrics/README.md) | `node --test tests/integrations/metrics.test.ts` 验证缺库、锁冲突和事务清理。 |

验证[可选包交付](../../plugins/delivery/docs/directory.md#准备生产依赖)时，准备 pnpm 11.9.0 和 tar，再运行 [`node tests/distribution/ignored-optional-delivery.integration.ts`](../../tests/distribution/ignored-optional-delivery.integration.ts)。此脚本使用本地合成包对照必需和可选依赖，无需完整 JR 构建。

### 单独交付 Node 入口

准备 Magpie、[完整 JR 构建](../development/build.md#独立构建-just-run)和下节的离线缓存。运行 [`node tests/integrations/extension-modules.integration.ts <JR 构建目录>`](../../tests/integrations/extension-modules.integration.ts)。

Magpie 原生请求、System Monitor 探针绑定和 Object Store 的两个客户端各自打成一个包。确认每个包只公开所选模块、能在 Node 中导入，且包根没有 `jr.yaml`。测试不调用外部服务。

### 离线安装 System One 消费项目

先按[源码准备](../development/setup.md#维护独立插件)准备 System One 和[完整 JR 构建](../development/build.md#独立构建-just-run)。确保 PATH 中有 Bun、pnpm 11.9.0 和 tar，分别用 `pnpm_config_store_dir`、`pnpm_config_cache_dir` 指向预热的存储和元数据缓存副本。

运行 [`node plugins/extensions/system-one/test/consumer.integration.ts <JR 构建目录>`](../../plugins/extensions/system-one/test/consumer.integration.ts)，分开核对：

- **独立包**：在单独的消费项目中从 Magpie 包导入 `/native`。
- **安装结果**：打包时省略可选的 Metrics，移开作者目录后离线安装。System One 项目中既没有 Metrics，也没有 Magpie。挂载的 `models` 返回本地型号详情，`schema` 包含 `account`。
- **通道选择**：比较显式 `via` 与设置请求选出的合成通道，核对各自的动作名和答案。

## 原生命令对照

- [mdpeek 对照](../../examples/mdpeek/README.md#在隔离目录复跑)：用同版目录发行物和插件包核对命令、动作和组合请求。示例依赖外部制品，由这项测试在安装后检查公开声明。
- [Decision 查询](../../examples/decision/README.md)：运行 [`node tests/integrations/native.integration.ts "<可执行文件路径>"`](../../tests/integrations/native.integration.ts)，传入示例要求的 decision-records 0.2.8（Windows 用 `.exe`）。只在临时副本核对版本、列表和详情。维护仓库决策从[计划与决策](../document-navigation.md#计划与决策)进入。

## 媒体输入与进程寿命

用[媒体设置测试](../../tests/integrations/media-settings.test.ts)对照解释器共用、单独覆盖和撤销。复用会话时，分别核对队首选择解释器和各次拼版按需读取质量的次数。

打包后按[共用示例](../../plugins/settings/README.md#共用一个值)核对两个挂载名。再设 Image Kit 的 `quality`，给未指定质量的拼版检查回执中的 `effective.output.quality`，确认业务实际用了设置值。

[进程内测试](../../tests/integrations/media-stdin.test.ts)核对字节限额和嵌入动作是否误读宿主 stdin。运行实际工具时按下表选择。

| 验收目标 | 命令与运行条件 |
| --- | --- |
| 输入来源 | [`node tests/integrations/media-stdin.integration.ts`](../../tests/integrations/media-stdin.integration.ts) 用 Image Kit 的本机依赖对照 CLI 路径和文档路径 |
| 拼版质量 | [`node --test tests/integrations/media-settings.integration.ts`](../../tests/integrations/media-settings.integration.ts) 需 Python、Pillow 和 PyYAML。对照大文件显式值 88 与外层预设 77；文件内同名预设替换后缺值时，用计数动作核对单次调用和复用会话的取值次数 |
| 排队与失联 | [`node tests/integrations/native-processes.integration.ts`](../../tests/integrations/native-processes.integration.ts) 查排队、撤销和失联，需 Python 标准库 |
| 空闲退出 | [`node tests/integrations/native-idle.integration.ts`](../../tests/integrations/native-idle.integration.ts) 查借用保活、归还后闲退和 Python 进程退出，需 Python 标准库和回环端口 |
| 取帧、图像计算、音频测量与重绘 | [`node tests/integrations/media-tools.integration.ts`](../../tests/integrations/media-tools.integration.ts) 在临时项目用合成片段验证时点、分区和数据重用。按[各插件说明](../../plugins/README.md#可选项目)准备 Python、FFmpeg、Pillow、NumPy、OpenCV 和 Matplotlib；绘图可单独指定 `PLOT_KIT_PYTHON` |

用同一组合成媒体对照进程复用时，见[四类媒体复验与成本](native-process-cost.md)。

## 私有 R2 对象存储

在源码中运行 `node --test tests/integrations/object-store*.test.ts`。只用合成输入、模拟上游和隔离索引，不接入真实 R2。

- [限额](../../tests/integrations/object-store-limits.test.ts)和[快照](../../tests/integrations/object-store-snapshots.test.ts)：用路径、附件和回执对照恰好达限与多一个位置或字节；最后一项越限时整批不访问上游。对照原件替换、短写和取消，检查上传字节及快照清理。
- [原件与存储](../../tests/integrations/object-store.test.ts)和[签名时长](../../tests/integrations/object-store-ttl.test.ts)：对照 HEAD、条件 PUT 和补查次数。区分日期缺失、无效和余量不足，核对确认过期及旧记录重新查询。
- [动作与内容目录](../../tests/integrations/object-store-cli.test.ts)：提高执行端限额，验证附件准备、去重及移走原件后的回执复查。
- [单件取回](../../tests/integrations/object-store-fetch.test.ts)：核对实际字节、响应释放和临时文件清理；用截断、超长和等长错内容区分长度及摘要校验，用中途取消和竞争创建确认不会交付残缺内容或覆盖目标。
- [默认客户端](../../tests/integrations/object-store-defaults.test.ts)：对照未命名与命名配置、缺失或无效设置、未授权和取消。仅准备或复查且全批命中确认时不取钥，同批首次联网或签名时只取一次。

按改动选择联验；使用隔离目录、合成原件和测试凭据，签名只比较字段，不回显链接、凭据或含签名请求的异常。

- [命令与独立 Node 客户端](../../tests/integrations/object-store-cli.integration.ts)：备好 Bun，运行 `node tests/integrations/object-store-cli.integration.ts`。
  - 在同一构建目录用模拟存储对照 CLI 与 `defaults.mjs`，切换绑定后两者的签名身份都应更新。
  - 另验显式 `--env`、全参数 `access.mjs`、随包样例、按次出链和失败输出；取回需验证有无本地确认都发 GET，缺件不补传。
- [大批次](../../tests/integrations/object-store-large.integration.ts)：为系统临时目录预留 512 MiB 以上，运行 `node tests/integrations/object-store-large.integration.ts`。
  - 在独立进程用回环 HTTP 比较 8 + 6 MiB 与 96 + 80 MiB，均按 A、B、A 输入。
  - 核验后替换原件 B，应仍只 PUT 两次且复查、出链保持原顺序；用收到的 PUT 字节服务 GET，取回的 B 应匹配原摘要。
  - 每 5 ms 采样（含同进程模拟接收端），大批次相对小批次的 RSS 峰值差和外部内存峰值差分别小于 128 MiB。
  - 只统计上传快照的逻辑大小，在首个 HEAD 到达时补采样；大批次快照峰值不超过 200 MiB，准备结束后快照目录须为空。
- **JR 实际补件**：在隔离实例按[附件示例](../../plugins/service/docs/requests/files.md#授权本机附件)提交合成内容。按[动作示例](../../plugins/extensions/object-store/docs/integration.md#传递原件和引用)绑定内容目录，把 `defs.source` 换成回执中的 `{sha256, size}`。`$store.check` 应返回 `files: 2`、`distinct: 1`，`bytes` 等于附件大小。
- **独立插件包**：在临时源码副本[打包](../../plugins/extensions/object-store/docs/integration.md#从源码打包)，[移开临时作者目录](../../plugins/build/docs/package.md#打包与验收)。在独立使用方从 PATH 排除 Bun，按[接入示例](../../plugins/extensions/object-store/docs/integration.md#接入插件包)安装、改名挂载并核对离线结果。用模拟确认和测试凭据调用 [Node 客户端](../../plugins/extensions/object-store/docs/integration.md#在受信-node-进程内出链)，验证包内 `access.mjs` 能读取 `index/*.sql`，只核对链接的目标、有效期和签名字段。
