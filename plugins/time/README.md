# 计算下次巡检时刻

`after` 把本轮时刻 `at` 加上间隔 `delay`，返回 `{nextAt}`。时刻是 Unix 毫秒数，间隔为正整数毫秒。传 `delay: null` 得到 `{nextAt: null}`，表示[停检当前对象](../service/docs/operations/events.md#选择触发条件)。

## 在请求中试算

按[随版路径](../README.md#组合随版工具动作)在 `jr.yaml` 中把 `plugins/time/jr.yaml` 绑定为 `clock`。在同目录保存 `next.yaml`：

```yaml
run:
  $clock.after: {at: 1000, delay: 5000}
```

运行 `global-jr run next.yaml`，首项的 `result` 是 `{"nextAt":6000}`。动作只做计算，重复运行不受当前时间影响。

## 在 Node 中使用

用 Node.js 24.18+ 在源码目录 `plugins/time/` 运行：

```sh
node --input-type=module <<'JS'
import { after, nextTime } from "@just-run/time";

console.log(after({ at: 1000, delay: 5000 }).nextAt); // 6000
console.log(nextTime(1000, null));                     // null
JS
```

自定义策略可以用 `nextTime(at, next)` 检查返回值：除 `null` 外，下一时刻必须是晚于本轮的安全整数。

要到点执行回调，用 [Runtime 的 `scheduleTime`](../runtime/README.md#本地事件和计时)。源码入口 `@just-run/time/triggers` 使用调度内核，返回的停止函数由调用方保管。
