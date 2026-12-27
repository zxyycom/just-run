# System Monitor

读取动作执行环境中的 CPU、内存和 NVIDIA GPU。按数据量和去向选择动作，表中链接是可复制的 JR 请求：

| 用途 | 动作 | 数据交付 |
| --- | --- | --- |
| 查看当前状态 | [systemSnapshot](examples/snapshot.yaml)（默认） | 只读，返回 `host` 与 `gpu`。CPU 约取 200 ms 差值，GPU 最多等 4 秒。 |
| 统计或绘图 | [systemSeries](examples/series.yaml) | 只读，取 1–60 秒，直接返回 `host`、`gpu`、`state` 三张表及计数。GPU 最多返回 256 行。 |
| 持续查看 | [systemWatch](examples/watch.yaml) | 观察 1–86400 秒，从同一个托管原单读最近值，结束返回计数。 |
| 长时留证 | [systemRecord](examples/record.yaml) | 记录 1–86400 秒，宿主写压缩块，JR 返回会话号、计数和字节数。 |

四个动作都可用 `gpu: false` 关闭 GPU。连续采样指定 `durationSeconds`，主机 `hostIntervalMs` 默认 5000，GPU `gpuIntervalMs` 默认 1000，间隔均取 1000–60000。字段见[结果契约](results.yaml)。

## 试跑请求

已安装 JR 时，在含本插件 `jr.yaml` 的目录执行 `global-jr run examples/snapshot.yaml`。

要改参数，可单独复制表中的请求。例如在 `series.yaml` 副本所在目录执行 `global-jr run --in <插件根目录> series.yaml`。`--in` 只选择动作来源，请求路径仍相对工作目录。

也可以从已恢复依赖的 JR 源码根直接运行：

```powershell
bun run just-run run --in plugins/extensions/system-monitor plugins/extensions/system-monitor/examples/snapshot.yaml
bun run just-run run --in plugins/extensions/system-monitor plugins/extensions/system-monitor/examples/series.yaml
```

读返回数组首项的 `result`。快照里看 `host` 和 `gpu.status`；短序列示例只采主机，`hostSamples` 应与 `host` 行数一致，`gpuStatus` 应为 `disabled`。

只有 `systemRecord` 要求在**执行动作的进程**中设置 `JR_SYSTEM_MONITOR_ROOT`，指向不经链接的私有绝对目录。每个目录同时只允许一份记录。下例从 JR 源码根运行，记录 30 秒：

```powershell
$env:JR_SYSTEM_MONITOR_ROOT = [IO.Directory]::CreateTempSubdirectory('jr-monitor-').FullName
bun run just-run run --in plugins/extensions/system-monitor plugins/extensions/system-monitor/examples/record.yaml
```

正常结束和取消时会封存尾块并释放占用。长时运行前先[选择满额行为](#选择满额行为)。

## 复用一次采集

按用途选择服务入口：默认的 `inspect` 只开放快照，`observe` 增加持续观察，`monitor` 开放全部动作。

1. 只查看时提交一次 `systemWatch`。需要留档时改用 `systemRecord`，同时查看则加 `live: true`。每次提交都会启动独立采集。
2. 用 JR 的 `query(id)` 查询同一原单。实时模式约每秒更新 `items[0].progress.latest`，普通记录约每 30 秒报告摘要。首次进度可见前稍后重查。进度更新会触发 JR 检查点写入。
3. 以 `host.atMs` 和各设备的 `atMs` 判断数据是否刷新。主机默认每五秒取一次，连续采集首个 CPU 差分窗口 `windowMs` 和忙碌率均为 `null`。离开页面只需停止查询；结束采集时按原单停止。

## 判断采集健康

JR 的 `done` 只说明动作已返回。按阶段核对采集质量：

- `systemWatch` 和 `systemRecord` 运行中看 `progress.health.quality`。
- 连续采集动作正常返回后看 `result.health.quality`，取消记录后看尾行的 `values.health.quality`。
- 快照的 GPU 状态见 `gpu.status`。

| 质量 | 含义 |
| --- | --- |
| `pending` | 正在等首条 GPU 数据，只在进度里出现。 |
| `complete` | 启用的来源有读数，未发现下述故障或缺口。单个指标仍可能为 `null`。 |
| `partial` | 有读数，但出现过 GPU 故障、设备流间隔超过两倍周期、丢行或主机漏采。 |
| `unavailable` | 主机或已启用的 GPU 没有可用记录。其余来源的记录仍可用。 |

看 `gpuStatus` 判断当前状态。恢复为 `ok` 后，`health.lastGpuFault` 和 `health.gpuRestarts` 仍保留历史故障与重启次数。短序列和记录可按 `state` 行定位变化时刻。

- 工具缺失（`missing`）：继续采主机。安装工具后重新发起采集。
- 意外退出或停滞（`stalled`）：等旧进程关闭后重启。停滞指无有效输出达 5 秒与三倍采样周期中的较大值。首次等待 1 秒，连续失败逐次翻倍，最长 60 秒；连续三行有效读数后恢复初始等待时间。

`health.maxGpuGapMs` 统计整个设备流从启动到首行、有效行之间及末行到当前或结束的最长间隔。没有有效行时为 `null`。多卡分析需另按 UUID 分组。

`health.maxHostDelayMs` 记录主机采样相对计划的最大延迟，`health.peakQueued` 记录排队行数峰值，`health.droppedStates` 记录因积压丢弃的状态行数。长时记录另报累计压缩时间 `compressMs` 和写入封块时间 `writeMs`。

## 在另一个项目里接收采样

要把短序列交给 Plot Kit、重放保存的数据或在 Node 应用里共享一个探针实例，见[组合与复用示例](docs/integration.md)。

## 读取记录

短时表每行直接给出 `atMs`、`monotonicMs` 和指标。长时记录按会话 UUID 和八位块号命名，从 `<session>-00000000.jsonl.gz` 开始，每块独立 gzip，按 5 分钟或 64 KiB 原文分块。

每行含 `session`、会话内递增的行号 `seq`、宿主接收时间 `atMs`、会话相对时间 `monotonicMs`、来源 `stream` 和指标对象 `values`。工作流和任务归属由使用方根据会话、设备和时钟另行关联。

- `host`：操作系统可见的逻辑 CPU 数、两次读数间忙碌率、总内存及空闲字节。首次或计时异常时忙碌率为 `null`。受容器和系统口径影响。
- `gpu`：每个可见设备一行，按 UUID 区分。来自一个持续查询的 `nvidia-smi` 进程；记录 GPU 和显存活动百分比、显存 MiB、功耗及上限 W、温度 °C、核心和显存频率 MHz。不可用值为 `null`，零值保留。
- `state`：开始、GPU 状态变化和结束。工具缺失、读取失败、无效行或长时间无返回时查 `missing`、`failed`、`invalid`、`stalled`；主机继续采集。`dropped` 是因缓冲区或短时返回上限而丢弃的设备行数，`missedHostTicks` 统计实际采集窗口内错过的主机周期，含尾段。

## 选择满额行为

宿主为每种策略使用独立的专用目录。容量按压缩块和暂存块的文件长度合计。`systemRecord` 返回的 `chunks`、`compressedBytes` 是本次会话累计写入量，已取走和已回收的块也计入。

| 需要保留什么 | 执行进程设置 | 空间不足时 |
| --- | --- | --- |
| 全部封块（默认） | 留空 `JR_SYSTEM_MONITOR_ROTATE` | 上限 32 MiB。记录失败，保留已封存的数据。意外退出后先核实原任务已结束，保存封块，再换新目录记录。 |
| 最近的封块，接受丢弃旧块 | 设置 `JR_SYSTEM_MONITOR_ROTATE=1`，固定使用同一目录 | 上限 31 MiB，另留 1 MiB 给元数据。插件压缩新块后重新盘点，先用接收方已释放的空间，再按修改时间从早到晚回收旧会话的块，最后按块号从小到大回收当前会话的块。 |

### 接收轮转封块

1. 接收方按 `session` 和块号读取 `.jsonl.gz`，在专用目录之外校验并保存。逐块确认后，只删除对应的已存封块。`.recording` 和所有 `.tmp` 由插件独占。
2. 遇到缺号或读取时文件消失，继续收取后续块，再用已收清单核对插件发布的 `.gaps.json`。插件只在抢先移走封块时记缺口。接收方可能已保存但还没删除该块；是否收到以接收方记录为准。
3. `.gaps.json` 在首次强制回收时产生，接收方只读。连续回收同会话相邻块会合并，保留最近 512 段。需要更长历史时由接收方增量保存。

   例如 `[{"session":"26416db9-94db-4ba6-93b6-228d550accbc","first":2,"last":4}]` 表示该会话的块号 2 至 4（含两端），与行号 `seq` 分开计数。

## 轮转记录意外退出后

在原机同一执行环境、同一目录重新提交 `systemRecord`。插件取得独占权后，丢弃未发布的写入暂存，对已移走的回收块补齐缺口再清理。新会话的块号和行号都从 0 开始。未封存的尾段可能丢失，不计入封块缺口。

自动接管遗留的 `.recording` 仅适用于 Windows 和 Linux，目录需支持硬链接。Windows 命名管道或 Linux 抽象套接字随进程退出释放。新写者须独占同一端点且标记与端点匹配。Linux 还需能读取 `/proc/self/ns/net` 并保持同一网络命名空间。

遇到占用时先核对原任务和目录，勿按文件年龄或 PID 手工删锁。活跃写者、旧式标记、身份不明或其他平台的遗留锁均不会被抢占。确认原任务已结束但无法接管时，保存封块，换新目录记录。
