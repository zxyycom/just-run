# 展开请求和清单

写请求时，按[请求语法](docs/requests.md)选择单次调用、多组输入或逐项指定动作。在 Node 中，先解析文本，再按需展开任务，核对每项调用谁、输入从哪里来。这两步都不执行动作。

例子在 `plugins/dsl` 用 Node.js 24.18+ 运行。其他项目用 `link:` 将 `@just-run/dsl` 指向这个[同版源码目录](../../docs/development/setup.md#单独消费源码入口)。

在 `dsl` 按锁恢复生产依赖（`yaml` 和指向相邻 `contracts` 的链接），就能解析文本、展开无调度任务或[读取清单](#读取清单里的声明)。

## 选择文档读取方式

从 `@just-run/dsl/document` 按用途选入口：

| 读取什么 | 读文件 | 解析文本 |
| --- | --- | --- |
| JR 请求、本地配置、项目清单 | `await readDocument(path)` | `parseRequest(text, "yaml")` 或 `parseRequest(text, "json")` |
| JSON 工具数据，如构建报告或 Node 包元数据 | `await readJson(path)` | `parseJson(text)` |

读 pnpm 生产锁等 YAML 工具数据，用 `@just-run/dsl/yaml` 的具名导出 `parseYamlDocument(text)`，返回值为 `unknown`。
这些入口都检查语法和重复键。JR 文档另查[文本大小和值结构](docs/requests.md#文件格式)，工具数据的字段和规模由调用方校验。

例如，查包名时可用 `readJson` 读 `package.json`。清单用 `version: ./package.json#/version` 取值时，交给[清单展开](#读取清单里的声明)按 JR 数据文件读取。

## 核对变体覆盖了哪个值

把 `parseRequest` 解析的值交给 `/tasks` 的 `expandUnscheduled`，检查任务结构并展开无调度请求。这两个入口都不需要 Execution。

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

请求含 `schedule` 时，`expandUnscheduled` 会拒绝请求。按谁负责校验调度来选入口。

### 转发前只检查任务

用 `/tasks` 的 `requestRoot` 检查请求外层，再把完整请求交给 `inspectTasks`。任务可以引用调度字段：

```js
import { requestRoot, inspectTasks } from "@just-run/dsl/tasks";

const root = requestRoot({
  run: { $sum: { a: 7, b: { $ref: "#/schedule/limits/cpu" } } },
  schedule: { limits: { cpu: 1 } },
});
const [task] = inspectTasks(root, new Map());
console.log(task.input.b); // 1
```

若先删掉 `schedule`，引用就找不到目标。转发时仍用 `root`，由接收方校验[调度要求](docs/requests.md#调度)。这条路径无需 Execution。

### 展开任务并校验调度

用 `/request` 的 `expandRequest` 取得任务和调度要求。导入这个入口时，DSL 就要能解析 `@just-run/execution/policy`，即使请求没有 `schedule`。

准备同版 `execution` 及其依赖，在 `dsl` 按锁恢复时包含开发依赖，以建立指向 `execution` 的本地链接，再运行：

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

读本地清单，先用 [`readDocument`](#选择文档读取方式) 取得原值 `doc`。从 `@just-run/dsl` 按读取范围选函数，传入清单路径 `file` 定位相对引用：

| 需要什么 | 调用示例 |
| --- | --- |
| 先列名字，再按名取入口 | `entryFields(doc, file, [], ["actions"])` |
| 项目名和所有公开动作 | `expandFields(doc, file, ["name"], ["actions"])` |
| 展开整份清单并检查未用定义 | `expandManifest(doc, file)`，可传第三个参数 `onRead` |
| 展开结果 `value` 和其中保留的文件引用 `files` | `manifestReferences(doc, file)` |

只校验内联 YAML 文本能否独立解析和展开，用 `checkInlineManifest(content, at)`。它不补读本地文件，`at` 只用于报错。

`onRead(path)` 在本次展开首次读到各数据文件时收到绝对路径。`files` 则按结果中的 JSON Pointer 汇集相对路径。
假设同目录的 `package.json` 有 `version` 字段：

- 清单只写 `defs: {v: ./package.json#/version}` 时，`onRead` 会收到路径，`files` 为空。
- 再写 `version: $/defs/v`，`files.get("/version")` 就包含 `package.json`。

例如，只查[笔记动作](../../examples/command-tree/jr.yaml)的说明和版本，不读动作契约。给 `entryFields` 传第五个参数，限定每个入口要取的字段：

```js
import { entryFields } from "@just-run/dsl";
import { readDocument } from "@just-run/dsl/document";

const file = "../../examples/command-tree/jr.yaml";
const doc = await readDocument(file);
const fields = entryFields(doc, file, ["description", "version"], ["actions"],
  { actions: ["description", "version"] });
const actions = fields.exports?.actions ?? {};
console.log(Object.keys(actions)); // count、transform、upper、bracket
console.log(actions.count);        // { description: '返回去除首尾空白后的字符数' }
```

枚举名字不展开各项的值。访问 `actions.count` 才从合并后的声明中取字段。`count` 没有自己的版本，调用方可取 `fields.version`。模块路径简写仍是字符串。

要按需读绑定，用 `entryFields(doc, file, ["plugins"], [], { plugins: "byName" })`。可先枚举绑定中的键，访问具体字段时才展开它的值。

### 哪些值会展开？

同一次读取的字段共用文件缓存和展开预算。选择范围穿过引用和 `$merge`，相对路径按声明所在文件定位。

JR 按[声明位置](../../docs/composition/manifest.md#复用声明)解释引用。动作的 `uses` 下写 `help: {$ref: "#/defs/amount"}` 会引用额度；同一行放在自定义的 `extra` 下则保留原对象。
清单顶层、动作和绑定中的附加数据、示例和 Schema 内部都保留原值。请求里的 `$/defs/base` 也只是文本。

在 `exports.cli` 中，`extra: $/defs/base` 是否展开取决于合并后的命令节点：

- 与脚本入口的 `module` 或命令树的 `call`、`commands` 同级时，`extra` 是附加数据，保留原文。
- 命令组没有 `call` 和 `commands` 时，`extra` 是[内联子命令](../cli/README.md#路径与别名)，展开引用。
