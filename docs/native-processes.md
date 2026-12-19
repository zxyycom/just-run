# 媒体插件的 Python 进程寿命

普通命令和清单动作继续单次执行。需要在同一 Node 应用中连续测量图片时，优先给 `image.measure` 显式绑定一个串行进程。零散执行、需要并行、需要隔离第三方库状态或需要随时中断整个外部工具树时，不要共享该进程。此入口供源码装配，和[原生命令的字符串参数协议](plugins.md#原生命令)分开。

媒体命令接收不超过 1 MiB 的 YAML 或 JSON 请求文档。给文件名时，相对路径从文档目录解析；给 `-` 时，CLI 读取调用方的标准输入并以调用目录为基准。嵌入、托管或复用动作请直接传参数对象或可访问的请求文件路径；`request: "-"` 在这些动作中会报错。

## 用同一个动作比较

从 Just Run 仓库根运行下列 ESM 示例（Node 24.18+，本机需 Pillow，替换图片路径）。直接调用只读一次；第二段用同一绑定取两个不同像素。图片至少 2×1。

```js
import { measure } from "./plugins/image-kit/actions.mjs";
import { createLifecycle } from "./packages/runtime/lifecycle.ts";
import { createRuntime } from "./packages/runtime/runtime.ts";
import { pythonBinding } from "./plugins/native-process/index.ts";

const sample = x => ({ images: ["sample.png"], points: [[x, 0]] });
console.log(await measure(sample(0))); // 单次

const app = createLifecycle({
  pixels: pythonBinding(measure, { version: "0.1.0" }),
});
try {
  const lease = await app.acquire("pixels", { holder: "review" });
  const jr = createRuntime({ plugins: { measure: lease.value.action } });
  lease.defer(() => jr.close());
  for (const x of [0, 1]) console.log(await jr.call("measure", sample(x)));
  await lease.release();
} finally {
  await app.close();
}
```

装配方式：

- [生命周期](../packages/runtime/README.md#管理插件实例)按环境和绑定名共享，首次进入进程传输才启动 Python。每个绑定固定一份动作、实现版本、工作目录（默认装配时的目录）及解释器（`python` 选项优先，其次各插件的 `*_KIT_PYTHON`，最后 Windows 的 `python` 或其他系统的 `python3`）。需要固定解释器文件时给绝对路径。版本是装配者指定的修订标记，不做文件校验。换版本、换参数或换目录时新建绑定，旧绑定不热换代码。
- 同一环境中的多位使用者各自 `acquire`、`release`。把在途工作或本方 Runtime 关闭登记到自己的 `lease.defer`，不直接关共享进程。带长期额度时给 `pythonBinding` 传 `uses`，给环境传[同一个资源池](../packages/runtime/README.md#同时限制实例和动作)。票覆盖实例寿命，包含空闲期和失联后的重建。动作增量单独声明。
- `app.inspect()` 可查持有者，`lease.value.busy` 可查取数、排队、在途调用或进程回收。动作结束不等于借用已归还。单独关闭示例中的 `jr` 不关闭 `app`。
- 复用不缓存业务结果。已有 `jr.yaml` 的槽位、校验和动作额度仍由装配方声明；手动创建 Runtime 时需要这些选项就按源声明传入。相对路径按绑定的工作目录解释；共享应用优先传绝对路径和对象，`request: "-"` 消费的是宿主的一次性标准输入。

## 装配到按需宿主

在同一 Node 进程里，由装配方为每次借用登记 [`borrow` 保活](instances.md#显式开启空闲退出)。下面沿用上例的 `app` 创建方式，替换其后的使用与关闭部分。`config` 指向已设置 `autoStart: true` 和 `idleTimeoutMs` 的本机配置。

```js
import { serve } from "./src/server.ts";

const service = await serve(config, { onDemand: true });
const stopped = service.closed.then(() => app.close());

async function measureOnce(input) {
  const giveBack = service.hold("borrow");
  try {
    const lease = await app.acquire("pixels", { holder: "review" });
    try {
      return await lease.value.action(input);
    } finally {
      await lease.release();
    }
  } finally {
    giveBack();
  }
}

console.log(await measureOnce(sample(0)));
await stopped; // 由装配方等待整个环境收尾，不在每次借用里关服。
```

先保活再申请，申请失败也要解除保活。成功时等动作和借用方清理全部完成，再解除保活。最后一项阻塞解除后才重新计时，空闲的共享进程可以留到下次借用。宿主只识别借用；`service.closed` 表示监听已关闭，装配方还要等 `app.close()` 完成，确认进程和管道关闭后才还票。

## 传输与失败

[单次入口](../plugins/native-process/python.mjs)按原来的参数数组执行，标准输入是一份 JSON，标准输出是一份 JSON。四个插件独立打包，不能静态导入包外文件。每个包的 `python.mjs` 是该源的随包副本，改动时同步四份；下方媒体工作流会校验一致性。独立命令和插件包无须安装复用模块。

[复用入口](../plugins/native-process/index.ts)使用同目录的 [worker.py](../plugins/native-process/worker.py) 加载入口的 `execute(packet)`。UTF-8 每行一帧，就绪帧是 `["ready", PID]`，请求是 `[id, packet]`，回应是 `[id, exitCode, stderr, result]`。只给受信的串行工具使用。Python 级诊断按调用捕获；成功只返回原业务值，业务错误保留消息、`stderr` 和 `exitCode`。进程自身的诊断另行排空，仅在失联错误附最近 4096 个字符。绘图带 `source` 时仍保留已有的 `partial` 语义。

| 情况 | 调用方观察和处置 |
| --- | --- |
| 排队中撤销 | 从队列删除，仅该调用失败。传入动作自己的 `signal`，不要用它终止共享环境 |
| 已发送后撤销 | 本次等待撤销，丢弃该进程；其他未发送项等旧进程关闭后在新进程执行。直接子进程可终止；Windows 启动器间接启动时用 EOF 等当前工作退出。取消不回滚文件，也不保证已启动的 FFmpeg 子孙进程随之停止 |
| 启动失败、未发送时失联、队列或请求超限 | 动作边界 `error.delivery === "not-sent"`，本次请求未交给 Python |
| 已开始写入后失联、响应错号、格式错误或超限 | `error.delivery === "unknown"`，先核对输出和回执；未发的同队请求报 `not-sent`。两者都不自动重放。下一次显式调用重新启动 |

这些字段属于插件错误；通过 Runtime 调用时检查错误的 `cause` 链。一次只允许一帧在途，收到匹配的完整回复才写下一帧。每个实例最多接收 64 项（包括取数、排队和执行）；待发加在途的编码字节、单个响应帧各限 4 MiB，Image Kit 各限 16 MiB。上限含协议开销。大数据优先传文件引用。

## 离线复核与选型

在仓库根运行：

- [`node workflows/native-processes.ts`](../workflows/native-processes.ts)：只需 Python，使用受控的临时文件屏障、异常退出及错号，核对撤销、队列、分片、失联、切版、借用和归还。
- [`node workflows/native-idle.ts`](../workflows/native-idle.ts)：只需 Python 标准库。在临时目录和回环端口上推进宿主时钟，验证借用跨过闲退阈值后仍可复用同一 PID，归还后满一个空闲期自动关服，环境收尾后原 PID 已退出。
- [`node workflows/native-media.ts 5`](../workflows/native-media.ts)：依赖见[媒体项目](../plugins/README.md#可选项目)。用合成的 0.3 秒音视频、两像素 PPM 和 2×2 热图走 Runtime。对照查轨、交替取帧、交替取色和绘图；核对业务值、成品 PNG 字节、错误消息、标准错误及退出码。额外的失败样本不计入耗时。计数可改为不小于 2 的整数。

先看工作量。N 次顺序成功调用，解释器无需探测子进程；单次选取命令 N 次、启动 N 次，复用只在绑定时选一次、启动一次。每次仍编码请求和响应各一次，按总字节 B 做 O(B) 传输和解码。复用多一次请求 Buffer 构造和响应分片合并，按帧线性复制，队列各入、出 N 次，按有序 Set 删除撤销项，平均每项 O(1)，一次失联通知 O(Q) 个相关等待者。总时间 O(N + B)，另计工具计算和外部进程；额外存储为 O(Q + 在途及排队字节 + 最大回复)，另计调用输入、编码临时量及 Python 库驻留。没有跨环境扫描，也不省去 FFmpeg 或 ffprobe 调用。

Windows、Node 24.20.0、Python 3.12（绘图用 3.13 虚拟环境）的一轮 N=5 记录。每格先单次后复用，毫秒为 Runtime 调用窗口；首调包含启动，后四次取排序后第 3 项。空闲内存取末次成功后工作 Python 自报 PID 对应的工作集，单次进程均已退出。字节为 Node 直连管道总量，含协议，受路径长度影响。

| 动作 | 发 / 收字节（单次 → 复用） | 首调 ms | 后续 ms | 5 次总计 ms | 复用空闲 MiB |
| --- | --- | ---: | ---: | ---: | ---: |
| audio.tracks | 905 / 1855 → 930 / 1934 | 1006 → 550 | 700 → 107 | 3639 → 981 | 17.2 |
| video.frames | 1825 / 6570 → 1850 / 6649 | 700 → 813 | 701 → 415 | 3992 → 2432 | 19.5 |
| image.measure | 1100 / 4210 → 1125 / 4289 | 610 → 548 | 594 → 3.48 | 2962 → 561 | 21.3 |
| plot | 1090 / 2240 → 1115 / 2319 | 5280 → 3357 | 3022 → 179 | 18174 → 4101 | 78.0 |

观察到四组直接启动均为 5 → 1。小图频繁取色的收益最明确。批量绘图需要为库和图形对象留出内存；这组短样本不能证明长期内存稳定。音视频仍需外部工具，长片和并发吞吐未在这组数据中验证。单次先跑，系统缓存、字体缓存和并行负载会影响时延；这些读数用于选择路线，不设机器耗时门槛。
