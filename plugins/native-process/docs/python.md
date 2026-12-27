# 媒体插件的 Python 进程寿命

Audio、Image、Plot 和 Video Kit 的 CLI 和清单动作默认每次启动独立的 Python 进程。零散调用、并行处理或需要隔离第三方库状态时，保留默认方式。已有程序只需按字符串参数调用，见[原生命令](../../actions/docs/binding.md#原生命令)。

在同一 Node 应用中连续调用同一个媒体动作时，可用 `pythonBinding` 复用串行进程。例如，批量取色时让 `image.measure` 只加载一次图像库。单个使用方可以[自行创建和关闭会话](../README.md#复用-python-进程)，多个使用方可按下例共享。

程序调用媒体动作时，传参数对象或进程可访问的请求文件路径。标准输入属于调用程序；`request: "-"` 仅用于各插件提供的命令行入口。

## 用同一个动作比较

准备 JR 源码、Node.js 24.18+、项目依赖和装有 Pillow 的 Python。从仓库根目录运行下列 ESM 示例，把 `sample.png` 换成至少 2×1 的图片。

```js
import { measure } from "./plugins/extensions/image-kit/actions.mjs";
import { createLifecycle } from "./plugins/runtime/lifecycle.ts";
import { createRuntime } from "./plugins/runtime/runtime.ts";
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

第一次调用启动独立进程，后两次共用一个进程。前两次都取点 `[0, 0]`，核对结果中的 `items[0].points[0].rgba` 一致；第三次取点 `[1, 0]`。复用的是进程，不缓存业务结果。

## 共享与释放

[实例环境](../../runtime/docs/lifecycle.md)默认按绑定名共享会话。每位使用者各自 `acquire`、`release`，把等待在途工作或关闭本方 Runtime 的步骤登记到自己的 `lease.defer`，不直接关共享进程。

用 `app.inspect()` 查持有者，用 `lease.value.busy` 查取数、排队、在途调用或进程回收。动作结束不等于借用已归还。单独关闭示例中的 `jr` 不关闭 `app`。

### 固定会话配置

- 绑定固定动作、实现版本和工作目录（默认为装配时的目录）。版本是装配者指定的修订标记，不做文件校验。换版本、绑定参数或目录时新建绑定。相对路径按绑定的工作目录解释；共享应用优先传绝对路径和对象。
- 会话首次发送时启动 Python。解释器依次取 `python` 选项、插件的 `*_KIT_PYTHON`、专属设置、[共用设置](../../settings/README.md#共用一个值)、平台默认值（Windows 为 `python`，其他系统为 `python3`）。要固定文件时给绝对路径。
- 只由队首选择解释器。选定前失败或撤销时，下一项接手；选定后要换解释器须新建会话。图片拼版质量等业务偏好仍按次读取。

手动创建 Runtime 时，按需传入 `jr.yaml` 中声明的槽位、校验和动作额度。

要限制进程的长期占用，给 `pythonBinding` 传 `uses`，给实例和动作环境传[同一个资源池](../../runtime/docs/lifecycle.md#同时限制实例和动作)。长期占用包括空闲期和失联后的重建，动作只声明增量。

## 装配到按需宿主

在同一 Node 进程里，由装配方为每次借用登记 [`borrow` 保活](../../service/docs/operations/instances.md#显式开启空闲退出)。下面沿用上例的 `app` 创建方式，替换其后的使用与关闭部分。`config` 指向已设置 `autoStart: true` 和 `idleTimeoutMs` 的本机配置。

```js
import { serve } from "./plugins/service/server.ts";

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

先保活再申请，申请失败也要解除保活。成功时等动作和借用方清理全部完成，再解除保活。最后一项阻塞解除后才重新计时，空闲的共享进程可以留到下次借用。

`service.closed` 表示监听已关闭。装配方还要等 `app.close()` 完成，确认进程和管道关闭后才还票。

## 传输与失败

[单次入口](../python.mjs)默认通过标准输入接收一份 JSON，通过标准输出返回一份 JSON。独立命令和插件包都自带这个入口。

[复用入口](../index.ts)使用 [worker.py](../worker.py) 加载 `execute(packet)`，只用于受信的串行工具。UTF-8 每行一帧：

- 就绪：`["ready", PID]`
- 请求：`[id, packet]`，`id` 是正整数，`packet` 是对象
- 最终回应：`[id, exitCode, stderr, result]`

### 按需补充字段

[Image Kit](../../extensions/image-kit/README.md#第一次拼版) 的 `board` 动作传入 `request` 路径时，由 Python 解析文件并合并预设。只有质量仍缺省时，才向本次调用补取一次设置。不重读文件，也不重放动作。

- 单次入口增加 `--deferred`，按行写入 JSON。进程需要补充时先单独输出一个 `?` 字节，等宿主写入一行设置对象，再返回一份 JSON。
- 复用入口发送 `[id, packet, "deferred"]`。进程可在最终响应前发出 `[id, "fields"]`，宿主只向原请求回复 `[id, 设置对象]`。取值失败时关闭等待补充的进程，不把下一项当成补充数据。

### 复用会话的错误与容量

Python 级诊断按调用捕获。成功只返回原业务值，业务错误保留消息、`stderr` 和 `exitCode`。进程自身的诊断另行排空，仅在失联时附最近 4096 个字符。绘图带 `source` 时保留 `partial` 语义。

| 情况 | 调用方观察和处置 |
| --- | --- |
| 排队中撤销 | 从队列删除，仅该调用失败。传入动作自己的 `signal`，不要用它终止共享环境 |
| 已发送后撤销 | 本次等待撤销，丢弃该进程；其他未发送项等旧进程关闭后在新进程执行。直接子进程可终止；Windows 启动器间接启动时用 EOF 等当前工作退出。取消不回滚文件，也不保证已启动的 FFmpeg 子孙进程随之停止 |
| 启动失败、未发送时失联、队列或请求超限 | 动作边界 `error.delivery === "not-sent"`，本次请求未交给 Python |
| 已开始写入后失联、响应错号、格式错误或超限 | `error.delivery === "unknown"`，先核对输出和回执；未发的同队请求报 `not-sent`。两者都不自动重放。下一次显式调用重新启动 |

通过 Runtime 调用时，沿错误的 `cause` 链查找上述插件错误。收到匹配的最终回复才发送下一项。

每个实例最多接收 64 项（包括取数、排队和执行）。待发与在途请求的总编码字节数、单个响应帧各限 4 MiB，Image Kit 各限 16 MiB，均含协议开销。首帧和补充帧合计到该请求结束。大数据优先传文件引用。

## 维护单次入口

四个工具的源码各自携带 `python.mjs`。使用方按[所选工具](../../README.md#媒体工具)准备依赖即可。维护者只在 Native Process 的 [python.mjs](../python.mjs) 修改共用实现；脚本选择和业务参数由各工具维护。

在[已准备的仓库根目录](../../../docs/development/setup.md#从本仓运行)先核对四个工具目录中同名副本的差异。确认可以覆盖后执行：

```sh
bun run sync:media-python
node --test tests/integrations/media-settings.test.ts
```

同步命令先检查全部路径，再更新并列出内容不同的副本。源和副本须是普通文件，不能经过符号链接或有其他硬链接。写入中途失败时，先核对报错文件和已更新的副本，再重试。同步成功后再次执行应不列出路径。

[一致性检查](../../../tests/integrations/media-settings.test.ts)和[复用成本测量](../../../docs/testing/native-process-cost.md)发现差异时报错，不回写副本。改动调用协议时，另按[媒体输入与进程寿命](../../../docs/testing/integrations.md#媒体输入与进程寿命)核对实际调用。
