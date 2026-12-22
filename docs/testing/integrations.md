# 验证外部工具与可选项目

[文档导航](../document-navigation.md) · [复跑入口](../development/guide.md#维护与复跑) · [隔离与证据](strategy.md#隔离与证据)

在 JR 根目录运行。按场景准备本机程序和样本，只使用受信的程序与合成输入。可选项目有自己的构建和运行依赖。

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

- [原件与存储](../../workflows/object-store.ts)：核对版本、取消、确认期限和授权域隔离。对照 HEAD、条件 PUT 和补查次数，区分写入证据充分、缺证和冲突；核对 Node 客户端签名及整批去重。
- [命令与动作](../../workflows/object-store-cli.ts)：在构建目录核对随包样例、配置隔离、按路径或清单 `share`、按回执 `url` 和失败输出。用 JR 内容目录保存的附件引用调用 `prepare`，移走原件后用回执调用 `resolve`。

**验证 JR 实际补件**：在隔离实例按[附件示例](../hosting/files.md#授权本机附件)提交合成内容。将回执中的 `{sha256, size}` 填入[附件引用示例](../../plugins/object-store/integration.md#传递原件和引用)的 `defs.source`，用 `check` 核对两个位置只有一份内容。要离线复查，按[命令与动作工作流](../../workflows/object-store-cli.ts)在隔离索引中预置同域确认，再用 `prepare` 取得两个位置的回执，移走测试原件后用 `resolve` 核对原顺序。

**单独验收插件包**：在临时插件源码副本[恢复依赖并打包](../../plugins/object-store/integration.md#接入插件包)，按[插件包验收](../distribution/package.md#打包与验收)移开临时作者目录。在独立使用方从 PATH 排除 Bun，再安装、改名挂载并离线检查。核对 `$store.check` 的去重统计；用模拟确认和测试凭据调用[Node 发送端](../../plugins/object-store/integration.md#在受信-node-进程内出链)，验证 `access.mjs` 能读取随包的 `index/*.sql`。只核对链接的目标、有效期和签名字段，不输出链接。
