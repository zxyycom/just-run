# 从 Node 查询和调用本地动作

要让别人用请求调用你的函数，先在 `jr.yaml` 中[绑定动作并试跑](docs/binding.md#模块与声明)。

已有清单时，用 `@just-run/actions/read` 查声明，用 `@just-run/actions` 调用受信的本地 JS/TS 模块。已有模块和绑定选项时，可[直接绑定](#直接绑定已导入的模块)。这些入口都不需要 CLI、Runtime 或调度内核。

## 在仓库外准备源码包

用 Node.js 24.18+ 和 pnpm 11.9.0。从同版源码的 `plugins/` 复制以下目录，保留并排布局、包清单和锁文件，不复制 `node_modules`。
在各目录内分别运行命令；`link:` 只建链接，不替相邻包恢复依赖。

| 需要什么 | 目录与命令 |
| --- | --- |
| 查声明或绑定已导入的模块 | 复制 `contracts`（无依赖）；在 `schema`、`dsl`、`actions` 各运行 `pnpm install --prod --frozen-lockfile --ignore-workspace --ignore-scripts` |
| 还要执行 | 另在 `execution` 运行同一生产安装命令；在 `actions` 运行上述命令时去掉 `--prod`，让它能解析可选的 `@just-run/execution` |

在相邻的 `app/` 中新建 `package.json`：

```json
{"private":true,"dependencies":{"@just-run/actions":"link:../actions"}}
```

在 `app/` 运行 `pnpm install --ignore-workspace --ignore-scripts`。以下代码用 `.mjs` 文件在该目录运行。

## 只查声明

把[笔记清单](../../examples/command-tree/jr.yaml)放到 `app/`。此时不需要 `text.mjs`。

```js
import { readActions, findAction } from "@just-run/actions/read";

const declarations = await readActions("./jr.yaml");
console.log(Object.keys(declarations.actions)); // count、transform、upper、bracket
const count = findAction(declarations, "count");
console.log(count.module, count.schema.properties.text.minLength); // ./text.mjs#count 1
```

`readActions(file, raw?)` 选取 `name`、`version`、`plugins`、`limits` 和 `exports.actions`，展开这些字段的引用与合并。
传原始文档 `raw` 时，仍按 `file` 定位相对路径。不会展开无关命令或验证默认动作。

枚举名称不展开每个动作的值。`findAction` 只查本层显式公开的名字，选中后才展开该项并检查[动作契约](docs/contracts.md#动作字段)。未公开返回 `undefined`，冲突或契约无效则报错。

返回值含 `name`、`module`、展开的声明 `spec` 和校验过的绑定选项。查到契约不表示模块存在或获准本地执行。

## 调用受信模块

再把同一示例的 [text.mjs](../../examples/command-tree/text.mjs) 放到清单旁。调用参数是动作名（不带 `$`）和 JSON 值，返回业务结果。

```js
import { callAction } from "@just-run/actions";

const file = "./jr.yaml";
const text = "  Notes  ";
console.log(await callAction(file, "count", { text })); // 5
console.log(await callAction(file, "transform", { text, via: { $upper: {} } })); // NOTES
console.log(await callAction(file, "transform", { text, via: { $bracket: {} } })); // (Notes)
```

直接给示例函数 `count` 传 `{text: ""}` 得到 `0`；通过动作调用会在 `#/text` 被拒绝。`via` 是[回调参数](docs/binding.md#回调参数)，由 `transform` 提供实际输入。

每次调用按指定清单重新读取声明。可用本层公开动作和 `plugins` 中的本地模块；只导入选中的动作及输入中声明的槽位、回调目标。模块顶层代码会执行，不能把不受信任的名字当作授权。

跨来源选版、YAML 组合或原生进程可用 [Local 运行请求](../local/README.md)。需要托管、授权或调度时，[选择相应的执行环境](../../docs/composition/invocation.md#选择运行方式)。

`callAction` 在加载目标模块前检查执行限制，嵌套动作也一样：

- 清单顶层或所选动作声明了 `runtime`、`auth`、`authorization`、`permissions`、`schedule`、`scheduler` 或 `limits` 时拒绝调用。
- 顶层 `deployment` 命中目标，或动作自身写了 `deployment`、`hosted: true` 或 `uses` 时，不能改由这个入口执行。

## 按项目约定传入预设

在[笔记清单](../../examples/command-tree/jr.yaml)副本的 `exports.actions.transform` 下，与 `module` 同级添加 `preset: {text: Notes, via: {$upper: {}}}`。先按预设调用，再换一组参数：

```js
import { actionFields, findAction } from "@just-run/actions/read";
import { callAction } from "@just-run/actions";

const file = "./jr.yaml";
const { declarations, fields } = await actionFields(file, undefined, ["titlePreset"]);
const input = findAction(declarations, "transform").spec.preset;
console.log(await callAction(file, "transform", input)); // NOTES
console.log(await callAction(file, "transform", { text: "JR", via: { $bracket: {} } })); // (JR)
```

预设只在调用方显式传入时才是实参。把其中的 `text` 改成数字，第一条调用会被输入契约拒绝；跳过它，第二条仍得到 `(JR)`。

如果项目把这组参数放在清单顶层的 `titlePreset`，只需把取值行换成 `const input = fields.titlePreset;`。

## 接到其他组合入口

- `@just-run/actions/read` 的 `actionFields(file, raw?, extra?)` 返回 `{declarations, fields}`。用 `extra` 指定需要一起读取的顶层字段。
- 由调用方选好来源、确认可见性并判重后，`parseAction(declarations, name, group)` 解析 `"plugins"` 或 `"exports.actions"` 中的一项，
  返回 `{name, at, module, spec, options}`。
- 只需绑定选项时用 `bindingOptions(spec, base, at, limits?, fallback?)`，`base` 为清单所在目录。它和 `parseAction` 都不编译 Schema。
- 发布或安装时，先核对动作名、模块路径和制品摘要，再用 `checkReleaseActions(release, directory)` 检查该版所有公开动作的声明和契约。
  检查时从制品目录 `directory` 读取外置 Schema，不加载动作模块。

## 直接绑定已导入的模块

已核实绑定选项时，直接用 `@just-run/actions/bind`，运行时只加载 Contracts 的值和模块检查函数。将 [text.mjs](../../examples/command-tree/text.mjs) 放到 `app/` 中即可试用，无需清单：

```js
import { bindModule } from "@just-run/actions/bind";
import * as notes from "./text.mjs";

const entry = { path: "./text.mjs", member: "count" };
const binding = bindModule(notes, entry, "count", { version: "local" });
console.log(binding.plugin.default === notes.count); // true
```

`bindModule(namespace, entry, at, options)` [检查导出](../contracts/README.md#只处理值或检查模块)，沿用传入的选项，不解析槽位也不执行动作。`at` 和 `entry.path` 用于定位错误。
省略 `member` 使用默认导出及模块钩子；具名函数不继承其他导出的钩子。
