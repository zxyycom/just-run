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
