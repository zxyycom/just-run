# 为开发探针准备工作区和计时

需要干净的临时目录时用 `workspace`，需要重复测量时用 `measure`。
两者都等待回调完成；回调失败时向调用方传递错误。这两个 JR 动作不运行外部命令。插件只依赖 Node 内置模块。

## 在 JR 项目中调用

示例需要已能运行 `global-jr`。把插件源码复制到使用方的 `probes/`，在使用方的 `jr.yaml` 中绑定它和要测的函数。
要先验证独立构建，可在 `probes/` 中运行 `global-jr build`（需 Bun）；下面的本地绑定直接使用源码。

```yaml
plugins:
  probes: ./probes/jr.yaml
  inspect: ./check.mjs#inspect
  sample: ./check.mjs#sample
```

在清单旁创建 `check.mjs`：

```js
import { stat } from "node:fs/promises";

export async function inspect({ directory, env }) {
  return { ready: (await stat(directory)).isDirectory() && (await stat(env.HOME)).isDirectory() };
}

export function sample({ index }) {
  return index;
}
```

### 调用工作区和计时动作

把以下请求保存为清单旁的 `workspace.yaml`。在该目录执行 `global-jr run workspace.yaml`，首项回执的 `result` 应为 `{"ready":true}`。

```yaml
run:
  $probes.workspace:
    run: {$inspect: {}}
```

将下一份请求保存为 `measure.yaml`，执行 `global-jr run measure.yaml`。回执的 `result` 中应有 `"iterations":2` 和[毫秒统计](#如何解读计时)。

```yaml
run:
  $probes.measure:
    runs:
      - {$sample: {}}
      - {$sample: {}}
```

`runs` 必须非空。JR 按数组顺序调用，每项收到 `{index}`，从 0 开始。任一项失败就停止。
JR 不允许在同一回调位置更换实参；要复用同一个目标，像上面这样分开写两项。

## 工作区的有效期

`workspace` 调用一次回调，传入 `{directory, env}`，返回回调结果。
`directory` 是系统临时目录下的新目录。`env` 只含下表中的路径，供子进程使用，不修改当前进程环境。

| 变量 | 调用回调时的状态 |
| --- | --- |
| `HOME`、`USERPROFILE` | 同一个已创建的用户目录 |
| `TMPDIR`、`TEMP`、`TMP` | 同一个已创建的临时目录 |
| `JR_HOME` | 工作区内尚未创建的路径 |

成功或抛错都会删除整个工作区。回调返回前应等子进程退出，把需要保留的结果带出目录。
这不是权限沙箱；若子进程需要 `PATH` 等其他变量，只合并必要项，不要把凭据写入报告。

## 如何解读计时

每次从发起回调计到回调结束，包括调度和异步等待。`iterations` 是次数，
`totalMs`、`minMs`、`maxMs`、`meanMs` 分别是总计、最短、最长和平均毫秒数。
摘要不包含回调结果。耗时受机器和输入影响，不适合作为固定性能门槛。

## 直接使用源码函数

在支持 TypeScript 的 Node 中，链接本目录为开发依赖，从 `@just-run/development-probes` 导入：

- `withWorkspace(async ({ directory, env }) => ...)` 使用同一套工作区和清理规则，返回函数结果。
- `measureRuns(iterations, async ({ index }) => ...)` 重复调用同一函数，返回上述计时摘要。次数必须为正安全整数。

### 在独立子进程中运行测量

从 `@just-run/development-probes/process` 导入 `runScenario(file, args, signal)`。
选择可信源码的固定绝对路径，校验参数后传入。函数用当前 Node 运行入口，返回 `{stdout, stderr}`。参数数组和取消信号均可省略。

子进程用[独立工作区](#工作区的有效期)作为当前目录，继承父进程的 `PATH` 和 Windows 的 `SystemRoot`。
非零退出、超时或输出过大时抛错。运行中取消时，探针终止直属子进程，等它退出并清理工作区后再传递取消原因。
场景另起的进程由场景自己管理。

### 选择回环地址

从 `@just-run/development-probes/loopback` 导入以下函数，返回地址均为 `127.0.0.1:端口`。

- 已持有服务器时用 `listen(server)` 直接监听，使用完由调用方关闭。
- 必须先填写配置时可用 `loopback()` 短暂探测空闲端口。返回前端口已释放，后续绑定可能因抢占失败。
