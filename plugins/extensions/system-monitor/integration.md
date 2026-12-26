# 组合与复用 System Monitor

从[采样动作](README.md)选取数据后，按使用方的运行方式选择交接方法。

## 用只读短序列绘图

在 JR 源码根下新建一个使用方目录，准备 Plot Kit 的 Python 依赖，在该目录的 `jr.yaml` 中绑定两个项目：

```yaml
plugins:
  machine: ../plugins/extensions/system-monitor/jr.yaml
  chart: ../plugins/extensions/plot-kit/jr.yaml
```

将下例保存为 `graph.yaml`，在使用方目录执行 `global-jr preview graph.yaml` 和 `global-jr run graph.yaml`。检查 `result.status` 为 `saved`，从 `result.image` 看空闲内存变化。

```yaml
run:
  $chart.plot:
    source: {$machine.systemSeries: {durationSeconds: 3, hostIntervalMs: 1000, gpu: false}}
    select: host
    kind: line
    x: {field: monotonicMs, unit: ms}
    y: {field: freeBytes, unit: B}
```

复盘时把 `source` 换成 `data`，填入已保存的 `result.data` 即可重绘。自己的统计动作也可声明 `slots: [/source]`，用 `await ctx.get(input.source)` 读取这份值或只读采样动作。

若已在消费项目安装两个插件包，将 `machine` 和 `chart` 分别绑定为 `{package: "@just-run/system-monitor"}` 和 `{package: "@just-run/plot-kit"}`，沿用同一份请求。

## 在同一 Node 环境共享探针

源码链接和插件包使用同一导入路径。只需共享探针时，在 `target: pack` 的构建请求中指定 `entries: {modules: ["./live"]}`，包根不含 `jr.yaml`。

将 `monitorBinding()` 交给 `createLifecycle`，各使用方分别取得同一绑定，把 `lease.value.action` 绑定为只读动作：

```ts
import { createLifecycle } from "@just-run/runtime/lifecycle";
import { monitorBinding } from "@just-run/system-monitor/live";

const app = createLifecycle({ machine: monitorBinding() });
```

读取时复用 GPU 进程；CPU 首次读取建立基线，间隔达到 200 ms 后按需更新。各使用方独立释放租约。

默认环境级实例保留到 `app.close()`，按使用期装配的实例在最后一个持有者释放时停止。

共享范围限于同一装配实例。独立的托管读者通过[查询原单](README.md#复用一次采集)查看最近值。
