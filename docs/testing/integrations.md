# 验证外部工具与可选项目

[文档导航](../document-navigation.md) · [复跑入口](../development/guide.md#维护与复跑) · [隔离与证据](strategy.md#隔离与证据)

在 JR 根目录用 `bun run gate --scope integrations` 补验媒体输入和对象存储的隔离测试。验证实际工具时，按下列场景准备受信的程序和合成输入。

## 原生命令对照

- [mdpeek 对照](../../examples/mdpeek/README.md)：准备 Bun 和已构建的 mdpeek 0.1.0 源码目录，含构建依赖、`src/cli.ts`、`dist/mdpeek.min.mjs`。运行 [`node tests/integrations/mdpeek.integration.ts "<mdpeek 源码目录>"`](../../tests/integrations/mdpeek.integration.ts)。
- [Decision 查询](../../examples/decision/README.md)：运行 [`node tests/integrations/native.integration.ts "<可执行文件路径>"`](../../tests/integrations/native.integration.ts)，传入示例要求的 decision-records 0.2.8（Windows 用 `.exe`）。只在临时副本核对版本、列表和详情。维护仓库决策从[计划与决策](../document-navigation.md#计划与决策)进入。

## System One 决策插件

恢复 JR 开发依赖，按[作者步骤](../../plugins/system-one/examples/system-one-composition.md#从源码打包和试跑完整示例)备齐 Magpie 和 Metrics。回到 JR 根目录运行 `bun run gate` 和 `node --test "plugins/system-one/test/*.test.ts"`。只用临时目录、模拟网关与回调。

在无作者源码的隔离目录分别验证独立命令和插件包。独立命令用 `examples boolean` 的输出检查文件和管道。插件包按[组合示例](../../plugins/system-one/examples/system-one-composition.md)在同一项目挂载命令并调用动作：

- **跳过两个可选包**：用 pnpm 11.9.0 的 `ignoredOptionalDependencies`，确认两包均未安装。核对 `models`、`match`、不带 `account` 的单次检查及 [模拟发送](../../plugins/system-one/examples/review/offline.yaml)。`check`、`check-media` 省略 `via` 时结果无此字段；传入回调只校验、不调用。执行缺 `via` 应被拒绝。单次发送、显式 `account` 检查和 `models --refresh` 应提示缺少 Magpie。
- **完整装配**：显式绑定 Magpie 后预览模型对比，应展开两项。分别执行一次单次发送和模拟发送；只有前者向模拟网关发送决策请求。统计库指向临时文件，核对两种通道的记录。
- **只跳过 Metrics**：核对默认发送、自定义 `onAttempt` 和启用本机写库三种情况。写库失败只提示，不改变答案或发送次数。

## 媒体输入与进程寿命

[进程内测试](../../tests/integrations/media-stdin.test.ts)核对字节限额和嵌入动作是否误读宿主 stdin。运行实际工具时按下表选择。

| 验收目标 | 命令与运行条件 |
| --- | --- |
| 输入来源 | [`node tests/integrations/media-stdin.integration.ts`](../../tests/integrations/media-stdin.integration.ts) 用 Image Kit 的本机依赖对照 CLI 路径和文档路径 |
| 排队、失联与退出 | [`node tests/integrations/native-processes.integration.ts`](../../tests/integrations/native-processes.integration.ts) 查排队、撤销和失联；[`node tests/integrations/native-idle.integration.ts`](../../tests/integrations/native-idle.integration.ts) 查借用保活、归还后闲退和 Python 进程退出。两者只需 Python 标准库，后者还要回环端口 |
| 取帧、图像计算、音频测量与重绘 | [`node tests/integrations/media-tools.integration.ts`](../../tests/integrations/media-tools.integration.ts) 在临时项目用合成片段验证时点、分区和数据重用。按[各插件说明](../../plugins/README.md#可选项目)准备 Python、FFmpeg、Pillow、NumPy、OpenCV 和 Matplotlib；绘图可单独指定 `PLOT_KIT_PYTHON` |

用同一组合成媒体对照进程复用时，见[四类媒体复验与成本](../resources/native-process-cost.md)。

## 私有 R2 对象存储

在源码中运行 `node --test tests/integrations/object-store.test.ts tests/integrations/object-store-cli.test.ts`。只用合成输入、模拟上游和隔离索引，不接入真实 R2。

- [原件与存储](../../tests/integrations/object-store.test.ts)：核对版本、取消、确认期限、授权域隔离和同批去重。对照 HEAD、条件 PUT 和补查次数，区分写入证据充分、缺证和冲突。
- [动作与内容目录](../../tests/integrations/object-store-cli.test.ts)：用附件引用调用 `prepare`，移走原件后用回执调用 `resolve`。核对配置选择、摘要和实际长度。
- [命令与独立 Node 客户端](../../tests/integrations/object-store-cli.integration.ts)：备好 Bun，另跑 `node tests/integrations/object-store-cli.integration.ts`，在构建目录验证随包样例、配置隔离、`share`、`url`、失败输出和 `access.mjs` 签名。

另按改动选择手动验收：

- **JR 实际补件**：在隔离实例按[附件示例](../hosting/files.md#授权本机附件)提交合成内容。按[动作示例](../../plugins/object-store/integration.md#传递原件和引用)绑定内容目录，把 `defs.source` 换成回执中的 `{sha256, size}`。`$store.check` 应返回 `files: 2`、`distinct: 1`，`bytes` 等于附件大小。
- **独立插件包**：在临时源码副本[打包](../../plugins/object-store/integration.md#从源码打包)，[移开临时作者目录](../distribution/package.md#打包与验收)。在独立使用方从 PATH 排除 Bun，按[接入示例](../../plugins/object-store/integration.md#接入插件包)安装、改名挂载并核对离线结果。用模拟确认和测试凭据调用[Node 发送端](../../plugins/object-store/integration.md#在受信-node-进程内出链)，验证包内 `access.mjs` 能读取 `index/*.sql`。只核对链接的目标、有效期和签名字段，不输出链接。
