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

## 对象存储

准备 Node.js 和 Bun，运行 `node --test workflows/object-store.ts workflows/object-store-cli.ts`。两组检查都使用合成输入和隔离索引，无需云端凭据。

- [存储与引用](../../workflows/object-store.ts)：模拟 HEAD 和条件 PUT，核对同键复查、确认期限、授权域隔离和签名结果。
- [命令与动作](../../workflows/object-store-cli.ts)：在构建目录验证随包样例、配置选择和错误输出。用 Generate 的离线 `demo/echo` 回执执行 `prepare`，移走原件后核对 `resolve`。

交付前在插件源码目录用 `global-jr install --project .` 恢复依赖，再按[插件包验收](../distribution/package.md#打包与验收)运行 `global-jr pack ../object-store.tgz`。移开临时作者目录，在独立使用方按[集成指南](../../plugins/object-store/integration.md#接入插件包)改名挂载。用包内样例对照[离线检查](../../plugins/object-store/README.md#启用与离线试用)，再用项目别名调用动作，验证发送端能从包内读取索引查询语句。

## Generate 离线交付与排队

- **独立项目**：准备 Bun，运行 [`node workflows/generate-project.ts`](../../workflows/generate-project.ts)。单独构建并安装 Generate，核对按需绑定渠道、动作取件和离线命令。JR 自构建不包含该可选项目。
- **托管交付**：准备 Bun 和[完整 JR 构建目录](../development/build.md#准备临时制品)，运行 [`node workflows/delivery.ts dist`](../../workflows/delivery.ts)，把 `dist` 替换为含 `just-run.min.mjs` 的目录。对照[托管示例](../../examples/README.md#组合交付和接入工具)核对首次查单中断、重启续查、无重复上传或提交及取件摘要。
- **提交与等待**：[`node workflows/generate.ts`](../../workflows/generate.ts) 查上传复用、受理不明和保留在途占用；[`node workflows/generate-queue.ts`](../../workflows/generate-queue.ts) 用离线替身核对必需额度排队、撤销、发前复核、停发和原号接续。确认受理不明时不重发、外部请求为零。
