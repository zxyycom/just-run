# 验证外部工具与可选项目

[恢复依赖](../development/setup.md#从本仓运行)后，在 JR 根目录用 `bun run gate --scope integrations` 补验媒体输入、对象存储等。独立插件和制品另验。使用受信程序、合成输入和[隔离环境](strategy.md#隔离与证据)。

## 独立插件与统计库

清单外插件先[点名准备](../development/setup.md#维护独立插件)。

| 对象 | 源码检查 | 观察点 |
| --- | --- | --- |
| [Mihomo](../../plugins/extensions/mihomo/README.md) | `bun run gate --plugin extensions/mihomo` | 离线模拟身份、管道和网络，核对只读摘要、观测和测量 |
| [Magpie](../../plugins/extensions/magpie/README.md) | `bun run gate --plugin extensions/magpie` | [状态查询](../../plugins/extensions/magpie/test/status.test.ts)对照静态路径、缺少执行端和按需调用；另查发现、选账户、缓存命中后目标变动和不重放 |
| [System One](../../plugins/extensions/system-one/README.md) | `bun run gate --plugin extensions/system-one` | 离线检查、替换通道与统计故障。手动接入见[离线组合示例](../../plugins/extensions/system-one/examples/system-one-composition.md) |
| [Metrics](../../plugins/extensions/metrics/README.md) | `node --test tests/integrations/metrics.test.ts` | 缺库、锁冲突和事务清理 |

复跑源码，失败时对照上表说明：

- **进程名与路径尾名冲突**：`node --test plugins/extensions/mihomo/test/mihomo.test.ts`。快慢帧单侧名称异常时，保留另一侧、流量总数和行序。
- **受信 Node 核验原连接**：`node --test plugins/extensions/mihomo/test/verification.test.ts`。
  同源冲突时 `verifyConnection` 返回 `null`；`queryExitWithVerification` 校验 TLS 后取证，放行才发出口 GET。
- **回执错配**：`node --test plugins/extensions/system-one/test/attempts.test.ts`。
  同题倒序完成，SQLite 和 `onAttempt` 分别按 `attemptId` 查回，重号不合并。
- **文本和附件计量**：`node --test plugins/extensions/system-one/test/inputs.test.ts`。
  开启 `details: true` 换图、拆题，`check-media` 的展开文本、原始附件和 JSON 字节数应与回调或入库统计逐笔一致。

### 验收插件制品

**Mihomo 同包交付**（Bun、pnpm 11.9.0、tar）：`node plugins/extensions/mihomo/test/mihomo.integration.ts`。

- 源码 JR 的 `mihomoSummary` 只返回四个摘要字段。
- 独立 Node 离线核对导入、类型、实走链和出口查询。冲突时默认只给进程名，`withProcessEvidence` 快慢帧都保留进程名和路径尾名。

[System One 随包快照演练](../../plugins/extensions/system-one/docs/snapshots.md)：在包外离线手动切换、回退模型参数或 AA 评测，另一份保持不变。

### 离线制品联验

以下两项可分别运行。打包机需同版的[完整 JR 构建](../development/build.md#独立构建-just-run)，`PATH` 中需有 Bun、pnpm 11.9.0 和 tar。
将 `pnpm_config_store_dir` 和 `pnpm_config_cache_dir` 分别指向独占的预热包存储和元数据缓存副本。

**包已缓存不等于没有网络请求**。对尚未核验发布时间的锁，pnpm 11.9.0 即使使用 `--offline` 也可能查询元数据。
保留默认校验，隔离外部源。需要时可用回环地址只读提供预热的原始元数据，核对实际请求去向。安装包移到新目录后能否只用 Node 安装，另行判断。

#### 单独交付 Node 入口

运行 [`node tests/integrations/extension-modules.integration.ts "<JR 构建目录>"`](../../tests/integrations/extension-modules.integration.ts)。
脚本在临时作者项目中为 Magpie 安装随版 Settings，再打包并移开作者目录。无需先准备仓内的 Magpie。

- **完整包**：核对 Magpie 清单保留 `jr-magpie` 命令和 `native`、`status` 动作，从包中导入 `./native` 和 `./status`。
- **单选包**：Magpie 的两个模块、System Monitor 探针绑定和 Object Store 的两个客户端分别打包。每个包只公开所选模块，Node 能导入，包根没有 `jr.yaml`。

#### 离线安装 System One 消费项目

在已准备插件的源码副本运行 `node plugins/extensions/system-one/test/consumer.integration.ts "<JR 构建目录>"`：

- **安装**：消费项目省略可选的 Metrics。打包后移开原项目，用 Node 在新目录安装，应无 Metrics 和 Magpie 依赖。
- **查询**：`models` 返回本地型号详情，`schema` 含 `account` 和 `attemptId`。纯文本样本的 `check-media` 返回 `textBytes: 39`、`attachmentBytes: 0`。
- **独立检查**：阻止导入其他 `@just-run/*` 入口后，`@just-run/system-one/inspect` 与 `jr review judge <file>` 结果一致。
- **通道**：显式 `via` 走 `$offline`，设置请求选出的授权回调走 `$send`。两者的 `answers.arrived.probability` 均为 `1`，后者详情还带回输入的 `attemptId`。

只验可选依赖的保留、省略和锁冲突时，选[安装和交付专项](entrypoints.md#安装和交付专项)中的 `ignored-optional-delivery.integration.ts`，无需完整构建。

### 验证托管时的绑定

模块能导入、命令能运行，都不能代替服务端接入。需要托管时，用[隔离实例](strategy.md#隔离与证据)从安装目录按[预览和核准步骤](../../plugins/service/docs/operations/attachments.md#预览并启用)另验：

- **离线检查**：保持[核验组合](../../plugins/extensions/object-store/docs/integration.md#只托管附件核验)不变，对照按锁恢复的完整发行件和插件包。核对开放范围、缺件失败、补件后新单成功及重复引用的统计。
- **按需取值**：用[状态查询组合](../../plugins/extensions/magpie/docs/status.md)和两个模拟网关，分别改变设置值和取值实现。按实际命中的端口区分是否取了新值、是否换了绑定。

两项的条件与观察示例见[独立制品复验](../records/investigations/261229-verify-hosted-settings.md)。

## 原生命令对照

- **mdpeek**：按[隔离复跑步骤](../../examples/mdpeek/README.md#在隔离目录复跑)准备同版目录发行物和插件包。安装后查公开声明，对照命令、动作、组合请求和退出码。
- **[Decision 查询](../../examples/decision/README.md)**：向 [`node tests/integrations/native.integration.ts "<可执行文件路径>"`](../../tests/integrations/native.integration.ts) 传入 decision-records 0.2.8（Windows 用 `.exe`）。

  在临时副本核对版本，对照直接调用与 JR 的列表和详情。
  无效选择器和非法参数应分别退出 1 和 2，JR 的结构化错误写入 `stderr`。维护仓库决策从[计划与决策](../document-navigation.md#计划与决策)进入。

## 媒体输入与进程寿命

用[媒体设置测试](../../tests/integrations/media-settings.test.ts)对照解释器共用、单独覆盖和撤销。复用会话时，分别核对队首选择解释器和各次拼版按需读取质量的次数。

打包后按[共用示例](../../plugins/settings/README.md#共用一个值)核对两个挂载名。再设 Image Kit 的 `quality`，给未指定质量的拼版检查回执中的 `effective.output.quality`，确认业务实际用了设置值。

[进程内测试](../../tests/integrations/media-stdin.test.ts)核对字节限额和嵌入动作是否误读宿主 stdin。运行实际工具时按下表选择。

| 验收目标 | 专项命令 | 前置与观察点 |
| --- | --- | --- |
| 输入来源 | [`node tests/integrations/media-stdin.integration.ts`](../../tests/integrations/media-stdin.integration.ts) | 需 [Image Kit](../../plugins/extensions/image-kit/README.md) 的本机依赖。用同名图片区分 stdin、文档目录和显式 `baseDir`，应分别取到红、蓝、绿 |
| 拼版质量 | [`node --test tests/integrations/media-settings.integration.ts`](../../tests/integrations/media-settings.integration.ts) | 需 Python、Pillow 和 PyYAML。大文件显式值为 88，外层预设为 77；文件内同名预设替换后缺值时，用计数动作核对单次与复用的取值次数 |
| 排队与失联 | [`node tests/integrations/native-processes.integration.ts`](../../tests/integrations/native-processes.integration.ts) | 需 Python 标准库。撤销排队项不打断在途进程；异常退出时区分 `unknown` 与 `not-sent`，两者均不自动补发 |
| 空闲退出 | [`node tests/integrations/native-idle.integration.ts`](../../tests/integrations/native-idle.integration.ts) | 需 Python 标准库和回环端口。借用跨过原期限仍为同一 PID，归还后闲退，Python 进程退出 |
| 取帧、图像计算、音频测量与重绘 | [`node tests/integrations/media-tools.integration.ts`](../../tests/integrations/media-tools.integration.ts) | 按[各插件说明](../../plugins/README.md#可选项目)准备 Python、FFmpeg、ffprobe、Pillow、NumPy、OpenCV 和 Matplotlib，绘图可指定 `PLOT_KIT_PYTHON`。用合成片段核对时点、分区和数据重用 |

用同一组合成媒体对照进程复用时，见[四类媒体复验与成本](native-process-cost.md)。

## 私有 R2 对象存储

只用合成原件、模拟上游、隔离索引和测试凭据，不接入真实 R2。签名只比较字段，不回显链接、凭据或含签名请求的异常。

### 按失败阶段复跑

运行 `node --test tests/integrations/object-store*.test.ts`：

- [限额](../../tests/integrations/object-store-limits.test.ts)：用回执对照恰好达限与多一个位置或字节。路径、清单和回执的最后一项越限时，整批不访问上游。
- [动作与内容目录](../../tests/integrations/object-store-cli.test.ts)：混合路径和附件，核对限额与去重。提高执行端限额后准备整批，移走原件再按回执复查。
- [快照](../../tests/integrations/object-store-snapshots.test.ts)：对照原件替换、短写和取消，检查快照字节和临时文件清理。
- [原件与存储](../../tests/integrations/object-store.test.ts)：核对 HEAD、PUT 和补查次数，区分清理日期缺失、无效与确认过期。[签名时长](../../tests/integrations/object-store-ttl.test.ts)另查安全余量和签名后的期限复核。
- [默认客户端](../../tests/integrations/object-store-defaults.test.ts)：对照命名配置、未授权和取消。准备或复查全批命中时不取钥；首次联网时按批取钥一次，按对象键核对条件 PUT。另查签名时重新取钥和成功取回的字节。
- [取回失败](../../tests/integrations/object-store-fetch.test.ts)：用截断、超长和等长错内容区分长度及摘要校验。中途取消和竞争创建时，核对流释放、临时文件清理和目标文件保护。

### 对照命令与独立客户端

准备 Bun，运行 [`node tests/integrations/object-store-cli.integration.ts`](../../tests/integrations/object-store-cli.integration.ts)。在同一构建目录对照 CLI 与 `defaults.mjs`，切换绑定后两者签名身份都应更新。

另验显式 `--env`、全参数 `access.mjs`、随包样例、按次出链和失败输出。取回时有无本地确认都应发 GET，缺件不补传。

### 大批次

为系统临时目录预留至少 512 MiB，准备回环端口，运行 [`node tests/integrations/object-store-large.integration.ts`](../../tests/integrations/object-store-large.integration.ts)。

两个独立进程用回环 HTTP 比较 8 + 6 MiB 与 96 + 80 MiB，均按 A、B、A 输入。

- **内容**：核验后替换原件 B，仍只 PUT 两次，复查和出链保持原顺序。用收到的 PUT 字节服务 GET，取回 B 应匹配原摘要。
- **内存**：每 5 ms 采样，含同进程模拟接收端。大批次相对小批次的 RSS 峰值差、外部内存峰值差分别小于 128 MiB。
- **临时盘**：只计上传快照的逻辑大小，首个 HEAD 到达时补采样。大批次快照峰值不超过 200 MiB，准备结束后快照目录为空。

### 验证补件和独立安装

- **JR 实际补件**：在隔离实例按[附件示例](../../plugins/service/docs/requests/files.md#授权本机附件)提交合成内容。补件授权只覆盖所选 JR 服务，向 R2 上传须另获授权。
  按[动作示例](../../plugins/extensions/object-store/docs/integration.md#传递原件和引用)绑定内容目录，把 `defs.source` 换成回执中的 `{sha256, size}`。`$store.check` 应返回 `files: 2`、`distinct: 1`，`bytes` 等于附件大小。
- **独立插件包**：在临时源码副本[打包](../../plugins/extensions/object-store/docs/integration.md#从源码打包)，[移开临时作者目录](../../plugins/build/docs/package.md#打包与验收)。在独立使用方从 PATH 排除 Bun，按[接入示例](../../plugins/extensions/object-store/docs/integration.md#接入插件包)安装、改名挂载并核对离线结果。
  用模拟确认和测试凭据调用 [Node 客户端](../../plugins/extensions/object-store/docs/integration.md#在受信-node-进程内出链)，验证包内 `access.mjs` 能读取 `index/*.sql`，只核对链接的目标、有效期和签名字段。
