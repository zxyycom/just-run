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

只需文件里的原值时，用 `@just-run/dsl/document` 的 `readDocument(file)` 读取 `jr.yaml` 后直接取值。要按 [JR 的声明位置](../../docs/composition/manifest.md#复用声明)展开引用，从 `@just-run/dsl` 选择读取范围：

- `expandFields(doc, file, ["name"], ["actions"])` 展开项目名和所有公开动作。
- `entryFields` 先列入口名，再按需取值。以[笔记清单](../../examples/command-tree/jr.yaml)为例，只选说明和版本，不读动作契约：

  ```js
  import { entryFields } from "@just-run/dsl";
  import { readDocument } from "@just-run/dsl/document";

  const file = "../../examples/command-tree/jr.yaml";
  const doc = await readDocument(file);
  const fields = entryFields(doc, file, ["description", "version"], ["actions"],
    { actions: ["description", "version"] });
  const actions = fields.exports?.actions ?? {};
  console.log(Object.keys(actions)); // 只枚举名字
  console.log(actions.count);        // { description: '返回去除首尾空白后的字符数' }
  ```

  对象只返回所选字段，模块路径简写仍是字符串。`count` 没有自己的版本，调用方可取 `fields.version`。省略最后一个参数则按名取完整入口。
  顶层选了 `plugins` 时可传 `{ plugins: "byName" }`，保留绑定的所有键名，访问字段时才展开它的值。
- `expandManifest(doc, file)` 展开整份清单，也检查未使用的定义。`manifestReferences(doc, file)` 还返回生效的数据引用文件，按展开后的 JSON Pointer 分组。

`file` 是清单来源路径。字段选择沿用同一份文件缓存和展开预算，穿过引用及 `$merge` 的各个分支；相对路径按声明所在的文件定位。

例如，在动作的 `uses` 下写 `help: {$ref: "#/defs/amount"}` 会引用额度，放在自定义的 `extra` 下则保留这个对象。
顶层、动作和绑定中的附加数据、示例和 Schema 内部都不按 JR 引用展开。请求里的 `$/defs/base` 也只是文本。

在 `exports.cli` 中，`extra: $/defs/base` 是否展开取决于合并后的命令节点：

- 与脚本入口的 `module` 或命令树的 `call`、`commands` 同级时，`extra` 是附加数据，保留原文。
- 命令组没有 `call` 和 `commands` 时，`extra` 是[内联子命令](../cli/README.md#路径与别名)，展开引用。
