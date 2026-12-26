# 展开请求和清单

写请求时，按[请求语法](docs/requests.md)选择单次调用、多组输入或逐项指定动作。在 Node 中，先解析文本，再按需展开任务，核对每项调用谁、输入从哪里来。这两步都不执行动作。

例子在 `plugins/dsl` 用 Node.js 24.18+ 运行。其他项目用 `link:` 将 `@just-run/dsl` 指向这个[同版源码目录](../../docs/development/setup.md#单独消费源码入口)。

在 `dsl` 按锁恢复生产依赖（`yaml` 和指向相邻 `contracts` 的链接），就能解析文本、展开无调度任务或[读取清单](#读取清单里的声明)。

## 核对变体覆盖了哪个值

`/document` 的 `parseRequest` 按[文件格式](docs/requests.md#文件格式)把 YAML 或 JSON 文本转成值，尚未检查任务结构。把值交给 `/tasks` 的 `expandUnscheduled` 展开无调度请求。这两个入口都不需要 Execution。

```sh
node --input-type=module <<'JS'
import { parseRequest } from "@just-run/dsl/document";
import { expandUnscheduled } from "@just-run/dsl/tasks";

const doc = parseRequest(`
run: {$sum: {a: 7, b: 2}}
variants: {original: {}, larger: {b: 5}}
`, "yaml");
const { tasks } = expandUnscheduled(doc, new Map());
const [first, second] = tasks;
console.log(first.input.b, second.input.b);   // 2 5
console.log(second.id, second.action);        // larger sum
console.log(second.sources["/b"]);            // /variants/larger/b
JS
```

对照[变体的覆盖规则](docs/requests.md#同一动作的多组输入)：`larger` 的 `b` 来自变体，`a` 仍来自模板。

这里的 `sum` 没有[槽位、回调或不透明字段](../actions/docs/contracts.md#动作字段)，所以传空表。若有 `slots`、`callbacks` 或 `opaque`，按不带 `$` 的动作名提供这些声明。它们会影响[引用与合并](docs/requests.md#引用与合并)。

## 保留调度要求

出现 `schedule` 时，`expandUnscheduled` 会拒绝请求。改用 `/request` 的 `expandRequest`，同时取得任务和[调度要求](docs/requests.md#调度)。

虽然 `@just-run/execution` 标为可选 peer，但导入 `/request` 时 DSL 包就要能解析 `@just-run/execution/policy`，即使请求没有 `schedule`。

另备同版 `execution` 及其依赖。在 `dsl` 按锁恢复时包含开发依赖，以建立指向 `execution` 的本地链接，再运行：

```sh
node --input-type=module <<'JS'
import { expandRequest } from "@just-run/dsl/request";

const doc = { run: { $sum: { a: 7, b: 2 } }, schedule: { limits: { cpu: 1 } } };
const { tasks, schedule } = expandRequest(doc, new Map());
console.log(tasks[0].id, schedule.limits.cpu); // default 1
JS
```

只检查这里的额度字段无需调度内核。若还写了 [`schedule.relations`](../execution/docs/scheduling.md#同批前置关系)，展开时要用同版 `vendor/scheduler-core` 的关系模型检查循环。

展开不检查动作能否执行。有绑定表时，把 `tasks` 和 `schedule` 一起交给 [Execution 预检](../execution/README.md#预检和执行一批任务)。

## 读取清单里的声明

从 `@just-run/dsl/document` 导入 `readDocument`，用 `const doc = await readDocument(file)` 读取 `jr.yaml`。再从 `@just-run/dsl` 选择：

- `expandFields(doc, file, ["name"], ["actions"])` 只取名称和公开动作。
- `expandManifest(doc, file)` 展开整份清单，连未使用的定义也会检查。

`file` 是清单来源路径，用来定位[跨文件引用](../../docs/composition/manifest.md#复用声明)。清单可用 `$/defs/base` 复用声明，请求里的同样字符串只是文本。
