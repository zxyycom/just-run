# 验证外部工具与可选项目

[文档导航](../document-navigation.md) · [复跑入口](../development/guide.md#维护与复跑) · [隔离与证据](strategy.md#隔离与证据)

在 JR 根目录用 `bun run gate --scope integrations` 补验媒体输入、Mihomo 和对象存储的隔离测试。验证实际工具时，按下列场景准备受信的程序和合成输入。

## 原生命令对照

- [mdpeek 对照](../../examples/mdpeek/README.md)：准备 Bun 和已构建的 mdpeek 0.1.0 源码目录，含构建依赖、`src/cli.ts`、`dist/mdpeek.min.mjs`。运行 [`node tests/integrations/mdpeek.integration.ts "<mdpeek 源码目录>"`](../../tests/integrations/mdpeek.integration.ts)。
- [Decision 查询](../../examples/decision/README.md)：运行 [`node tests/integrations/native.integration.ts "<可执行文件路径>"`](../../tests/integrations/native.integration.ts)，传入示例要求的 decision-records 0.2.8（Windows 用 `.exe`）。只在临时副本核对版本、列表和详情。维护仓库决策从[计划与决策](../document-navigation.md#计划与决策)进入。

## 媒体输入与进程寿命

[进程内测试](../../tests/integrations/media-stdin.test.ts)核对字节限额和嵌入动作是否误读宿主 stdin。运行实际工具时按下表选择。

| 验收目标 | 命令与运行条件 |
| --- | --- |
| 输入来源 | [`node tests/integrations/media-stdin.integration.ts`](../../tests/integrations/media-stdin.integration.ts) 用 Image Kit 的本机依赖对照 CLI 路径和文档路径 |
| 排队、失联与退出 | [`node tests/integrations/native-processes.integration.ts`](../../tests/integrations/native-processes.integration.ts) 查排队、撤销和失联；[`node tests/integrations/native-idle.integration.ts`](../../tests/integrations/native-idle.integration.ts) 查借用保活、归还后闲退和 Python 进程退出。两者只需 Python 标准库，后者还要回环端口 |
| 取帧、图像计算、音频测量与重绘 | [`node tests/integrations/media-tools.integration.ts`](../../tests/integrations/media-tools.integration.ts) 在临时项目用合成片段验证时点、分区和数据重用。按[各插件说明](../../plugins/README.md#可选项目)准备 Python、FFmpeg、Pillow、NumPy、OpenCV 和 Matplotlib；绘图可单独指定 `PLOT_KIT_PYTHON` |

用同一组合成媒体对照进程复用时，见[四类媒体复验与成本](../resources/native-process-cost.md)。

## Mihomo 连接与测量

两项验收都用合成身份和内存流，保留 Node 的 HTTP 解析。只核对 CONNECT 目标、TLS 参数和连接移交，不连接真实控制器、代理或站点。

- [源码测试](../../tests/integrations/mihomo.test.ts)：运行 `node --test tests/integrations/mihomo.test.ts`，核对 JR 摘要与回执、快慢帧、时限与取消、单次测量和连接释放。
- [插件包验收](../../tests/integrations/mihomo.integration.ts)：备好仓库开发依赖、Bun、pnpm 11.9.0 和 tar，运行 `node tests/integrations/mihomo.integration.ts`。在隔离项目中离线安装并调用 JR 动作；另解开同一包，核对独立 Node 入口、类型和观测结果。

## 私有 R2 对象存储

在源码中运行 `node --test tests/integrations/object-store.test.ts tests/integrations/object-store-cli.test.ts`。只用合成输入、模拟上游和隔离索引，不接入真实 R2。

- [原件与存储](../../tests/integrations/object-store.test.ts)：核对版本、取消、确认期限、授权域隔离和同批去重。对照 HEAD、条件 PUT 和补查次数，区分写入证据充分、缺证和冲突。
- [动作与内容目录](../../tests/integrations/object-store-cli.test.ts)：用附件引用调用 `prepare`，移走原件后用回执调用 `resolve`。核对配置选择、摘要和实际长度。
- [命令与独立 Node 客户端](../../tests/integrations/object-store-cli.integration.ts)：备好 Bun，另跑 `node tests/integrations/object-store-cli.integration.ts`，在构建目录验证随包样例、配置隔离、`share`、`url`、失败输出和 `access.mjs` 签名。

另按改动选择手动验收：

- **JR 实际补件**：在隔离实例按[附件示例](../hosting/files.md#授权本机附件)提交合成内容。按[动作示例](../../plugins/object-store/integration.md#传递原件和引用)绑定内容目录，把 `defs.source` 换成回执中的 `{sha256, size}`。`$store.check` 应返回 `files: 2`、`distinct: 1`，`bytes` 等于附件大小。
- **独立插件包**：在临时源码副本[打包](../../plugins/object-store/integration.md#从源码打包)，[移开临时作者目录](../distribution/package.md#打包与验收)。在独立使用方从 PATH 排除 Bun，按[接入示例](../../plugins/object-store/integration.md#接入插件包)安装、改名挂载并核对离线结果。用模拟确认和测试凭据调用[Node 发送端](../../plugins/object-store/integration.md#在受信-node-进程内出链)，验证包内 `access.mjs` 能读取 `index/*.sql`。只核对链接的目标、有效期和签名字段，不输出链接。
