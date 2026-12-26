# 媒体插件进程复用：复验方法和成本样本

用同一组合成输入比较[单次与复用进程](../../plugins/native-process/docs/python.md)。先确认业务值和成品字节一致，再比较启动次数、耗时和空闲内存。排队、失联和借用保活另按[媒体输入与进程寿命](integrations.md#媒体输入与进程寿命)验证。

## 复跑四类媒体测量

按[源码准备](../development/setup.md#从本仓运行)恢复依赖，确认 `PATH` 中有 FFmpeg、ffprobe 和 Python。Windows 使用 `python` 和 PowerShell，其他平台使用 `python3` 和 `ps`。
按[各插件说明](../../plugins/README.md#可选项目)在同一个解释器中备齐四个插件所需的库；使用虚拟环境时，把它的可执行文件目录放在 `PATH` 最前。

在 JR 根目录运行：

```sh
bun run just-run measure-native-process
```

[开发探针](../../plugins/extensions/development-probes/README.md#在独立子进程中运行测量)创建独立工作区，子进程不继承 JR 用户设置、`*_KIT_PYTHON` 或 `PYTHONPATH`。

[默认请求](../../requests/measure-native-process.yaml)每种模式测 3 次，报告在 `stdout`。整组共用 180 秒时限，超时或子进程非零退出会使请求失败。

要改变次数，把 `run: {$nativeBench.media: {count: 5}}` 通过标准输入交给 `bun run just-run run -`，从首项的 `result.stdout` 读报告。

`count` 为不小于 2 的安全整数，增加前先核对默认样本的总用时。

## 核对结果

[测量脚本](../../plugins/native-process/benchmarks/native-media.ts)检查四个插件随包的 `python.mjs` 与[单次入口](../../plugins/native-process/python.mjs)一致。以下动作先单次运行，再复用同一进程，均通过 Runtime 调用：

| 动作 | 合成输入和预期 |
| --- | --- |
| `audio.tracks` | 0.3 秒音视频，单条音轨，采样率 8000 |
| `video.frames` | 同一片段交替取第 0、1 帧，时点为 0、0.1 秒；两种模式对应帧字节一致 |
| `image.measure` | 两像素 PPM 交替取色，结果为红、蓝 |
| `plot` | 绘制 2×2 热图，状态为 `saved`，两种模式对应 PNG 字节一致 |

1. 每个动作的单次模式 `starts` 应等于 `count`，复用模式应为 1。只数 Node 在调用期间直接启动的子进程，不含 Python 调用的 FFmpeg 或 ffprobe。
2. 对照 `coldMs`（首调）、`nextMedianMs`（后续中位数）、`totalMs`（调用总耗时）和 `idleMiB`（空闲内存）。管道收发量看 `receivedBytes` 和 `sentBytes`。
3. 额外错误样本在插件边界核对消息、标准错误和退出码 1，不计入耗时。复用进程应保持原 PID，关闭会话后释放。

## 工作量

设同一会话连续成功调用 N 次，等待项数为 Q，请求与响应总字节为 B。两种模式都无需探测进程。单次模式选取解释器 N 次；复用模式只在首次发送时选取，业务偏好仍可每次读取。

拼版动作使用请求文件且合并预设后仍缺质量时，同一进程会[向宿主补取设置](../../plugins/native-process/docs/python.md#按需补充字段)。这会多一次往返，不增加拼版进程启动次数。若设置本身调用动作，另计该动作的成本。

- **正常调用**：每次编码请求和响应各一次，按字节传输和解码。复用还要构造请求 Buffer、合并响应分片，按帧线性复制。队列各入、出 N 次。合计 `O(N + B)`，另计工具计算和外部进程。
- **撤销和失联**：从有序 Set 删除撤销项，平均每项 `O(1)`；一次失联通知 `O(Q)` 个相关等待者。
- **额外存储**：`O(Q + 在途及排队字节 + 最大回复)`，另计调用输入、编码临时量和 Python 库驻留。

## 历史样本

需要估算启动节省和空闲内存的取舍时，参考[Windows 五次调用样本](_resources/native-process-cost/windows.md)。该轮对后四次取排序后第 3 项，当前脚本取中间两项的均值。比较绝对耗时前先统一环境和统计方法。
