# 验证外部工具与可选项目

[文档导航](../document-navigation.md) · [复跑入口](../development/guide.md#维护与复跑) · [隔离与证据](strategy.md#隔离与证据)

在 JR 根目录运行。按场景准备本机程序和样本，只使用受信的程序与合成输入。可选项目有自己的构建和运行依赖。

## Magpie 本机网关

运行 [`node --test tests/integrations/magpie.test.ts`](../../tests/integrations/magpie.test.ts)。用临时实例文件和模拟响应核对账户歧义、缓存切换、取消、原生 JSON 透传及发送次数。仅明确拒绝建连允许重试。

验证[插件包和独立命令](../../plugins/magpie/README.md)时，把 `JR_MAGPIE_GATEWAY` 指向模拟网关的配置，`JR_MAGPIE_CACHE_DIR` 指向独占临时子目录。用另一项目改名挂载命令、查询账户，按公开契约检查别名。预览应零发送；仅向回环模拟服务执行 `native`，验收一次 POST 及原始返回值。

## 原生命令对照

- [mdpeek 对照](../../examples/mdpeek/README.md)：准备 Bun 和已构建的 mdpeek 0.1.0 源码目录，含构建依赖、`src/cli.ts`、`dist/mdpeek.min.mjs`。运行 [`node workflows/mdpeek.ts "<mdpeek 源码目录>"`](../../workflows/mdpeek.ts)。
- [Decision 查询](../../examples/decision/README.md)：运行 [`node workflows/native.ts "<可执行文件路径>"`](../../workflows/native.ts)，传入示例要求的 decision-records 0.2.8（Windows 用 `.exe`）。只在临时副本核对版本、列表和详情。维护仓库决策从[计划与决策](../document-navigation.md#计划与决策)进入。

## 媒体输入与进程寿命

| 验收目标 | 命令与运行条件 |
| --- | --- |
| 输入来源 | [`node workflows/media-stdin.ts`](../../workflows/media-stdin.ts) 用 Image Kit 的本机依赖对照 CLI 路径和文档路径，核对嵌入动作不会误读宿主 stdin |
| 排队、失联与退出 | [`node workflows/native-processes.ts`](../../workflows/native-processes.ts) 查排队、撤销和失联；[`node workflows/native-idle.ts`](../../workflows/native-idle.ts) 查借用保活、归还后闲退和 Python 进程退出。两者只需 Python 标准库，后者还要回环端口 |
| 取帧、图像计算、音频测量与重绘 | [`node workflows/media-tools.ts`](../../workflows/media-tools.ts) 在临时项目用合成片段验证时点、分区和数据重用。按[各插件说明](../../plugins/README.md#可选项目)准备 Python、FFmpeg、Pillow、NumPy、OpenCV 和 Matplotlib；绘图可单独指定 `PLOT_KIT_PYTHON` |

用同一组合成媒体对照进程复用时，见[四类媒体复验与成本](../resources/native-process-cost.md)。

## 私有 R2 对象存储

准备 Node.js 24.18+ 和构建用的 Bun，运行 `node --test workflows/object-store.ts workflows/object-store-cli.ts`。只用合成输入、模拟上游和隔离索引，不接入真实 R2。

- [原件与存储](../../workflows/object-store.ts)：核对版本、取消、确认期限、授权域隔离和同批去重。对照 HEAD、条件 PUT 和补查次数，区分写入证据充分、缺证和冲突。
- [命令、动作与 Node 客户端](../../workflows/object-store-cli.ts)：在构建目录验证随包样例、配置隔离、`share`、`url`、失败输出和 `access.mjs` 签名。用 JR 内容目录中的附件引用调用 `prepare`，移走原件后用回执调用 `resolve`。

另按改动选择手动验收：

- **JR 实际补件**：在隔离实例按[附件示例](../hosting/files.md#授权本机附件)提交合成内容。按[动作示例](../../plugins/object-store/integration.md#传递原件和引用)绑定内容目录，把 `defs.source` 换成回执中的 `{sha256, size}`。`$store.check` 应返回 `files: 2`、`distinct: 1`，`bytes` 等于附件大小。
- **独立插件包**：在临时源码副本[打包](../../plugins/object-store/integration.md#从源码打包)，[移开临时作者目录](../distribution/package.md#打包与验收)。在独立使用方从 PATH 排除 Bun，按[接入示例](../../plugins/object-store/integration.md#接入插件包)安装、改名挂载并核对离线结果。用模拟确认和测试凭据调用[Node 发送端](../../plugins/object-store/integration.md#在受信-node-进程内出链)，验证包内 `access.mjs` 能读取 `index/*.sql`。只核对链接的目标、有效期和签名字段，不输出链接。
