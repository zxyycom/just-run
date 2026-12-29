# 用 JR 请求生成默认值

值已确定时直接[填写普通设置](../README.md#从模板开始)。需要按需计算时，在受信的全局层或用户层选择写法：

- 计算单个字段，在[字段内填写动作](#为单个字段填写动作)，动作直接返回该字段的值。
- 一次生成多个字段、返回对象字段或每次都要重新取值，用[单独的请求文件](#放置和执行规则)，动作返回一份设置对象。

插件从[主入口或 `/explicit`](development.md#从-node-调用) 导入 `createSettings`，用 `await settings.resolve(字段名)` 取值。主入口默认从受信的 `<JR_HOME>/jr.yaml` 选择本地动作；宿主也可[自行执行取值请求](#自行执行取值请求)。

**取值可能执行本机代码**。管理命令只做[预检](../README.md#结果不完整时)。[提供方授权表](providers.md)控制绑定的使用，不负责批准取值请求。

## 为单个字段填写动作

例如，插件把 `python` 声明为字符串，把 `quality` 声明为整数。全局项目公开了返回解释器路径的 `findPython` 和把输入翻倍的 `double` 时，可在用户层 `settings.yaml` 写：

```yaml
python: {$findPython: {}}
quality: {$double: 42}
```

读取 `quality` 时只调用 `double`，结果须为整数 `84`，不能是 `{quality: 84}`。本次已显式指定质量时不调用它。读取 `python` 才查解释器。两者各自按 [`first`](#何时重新取值) 复用。

用 [`settings schema`](../README.md#找到插件和可填字段) 查看目标层：支持内联的字段在 `anyOf` 里列出普通值和单动作两种写法。内联动作失败或结果不合声明时报错，不回退。

识别条件：

- **位置**：只看允许该来源的普通顶层字段。凭据、嵌套数据、数组元素、目录层、环境变量和显式参数都不会启动动作。
- **形状**：对象只含一个 `$动作名` 键，保留名 `$ref`、`$merge` 除外。
- **声明**：字段须明确排除对象，如 `type: string` 或只含标量的 `enum`。组合约束中，`allOf` 有一支排除即可，`anyOf` 或 `oneOf` 则须每支都排除。

若声明未明确排除对象，`{$double: 42}` 仍按数据校验，不会因校验失败改为执行。

## 让图片插件按需读取策略

在已[安装 `@just-run/settings`](development.md#改用-node-包交付) 的临时项目中运行脚本。另建一个空目录作为脚本的 `home`，下面的清单、动作和请求路径都相对于这个隔离用户目录，按需创建父目录。

脚本显式选择 `<home>/jr/` 为全局项目，不修改当前用户的全局清单。

在隔离用户目录的 `jr/jr.yaml` 中公开动作：

```yaml
exports:
  actions:
    defaults: ./policy.mjs
    double: ./policy.mjs#double
```

在隔离用户目录的 `jr/policy.mjs` 中写入：

```js
export default () => {
  console.log("policy called");
  return { quality: 85, format: "webp" };
};
export const double = n => n * 2;
```

在隔离用户目录创建 `.config/jr/settings/@demo/image/settings.jr/policy.yaml`：

```yaml
provides: [quality, format]
run:
  $defaults: {}
```

### 核对显式参数和按需执行

在临时项目根目录将下列脚本保存为 `read.mjs`，将路径参数换为实际路径（不含尖括号），再运行 `node read.mjs "<隔离用户目录的绝对路径>"`：

```js
import { join } from "node:path";
import { createSettings } from "@just-run/settings";

const home = process.argv[2];
if (!home) throw Error("请传入隔离用户目录");
const settings = createSettings({
  id: "@demo/image",
  fields: { quality: 80, format: "png" },
}, { home, jrHome: join(home, "jr"), cwd: home, env: {} });

console.log(settings.inspect("quality").requests); // 候选请求，不执行
console.log((await settings.resolve("quality", { quality: 75 })).values); // 75，不执行
console.log((await settings.resolve(["quality", "format"], { quality: 75 })).values); // 75、webp，执行一次
console.log(JSON.stringify(await settings.resolve("quality"))); // 85，sources.quality 为请求文件路径
```

核对输出：先看到 `policy.yaml` 的候选信息，再看到 `quality: 75`。**`policy called` 应只出现一次**，紧接着才出现同时含 `75` 和 `webp` 的结果。

第一次 `resolve` 只要质量，显式参数已经给足。第二次 `resolve` 执行一次动作，返回本次显式指定的质量 75 和动作给出的格式 `webp`。第三次读取复用动作的原始结果，因此质量是 85。

`inspect` 只列出可能影响结果的请求，即使已有可复用的结果也会列出。每项包含 `file`、`provides` 和 `load`。实际取值后，动作提供的字段在 `sources` 中标出文件路径：内联时是设置文件，单独请求时是请求文件。

解析失败时检查脚本指定的 `jrHome/jr.yaml`，确认导出了 `defaults`。当前工作目录下同名动作不能替代它。

### 对照同层覆盖

在隔离用户目录创建 `.config/jr/settings/@demo/image/settings.yaml`，分别写入下列内容并重跑脚本。同层显式字段优先于请求文件；第二次读取仍为 `format` 执行文件请求。

| 设置文件内容 | `inspect("quality")` 列出的请求 | 最后一次读取质量 |
| --- | --- | --- |
| `quality: {$double: 42}` | 只有 `settings.yaml` | 调用 `double`，得到 `84` |
| `quality: 90` | 无 | 不调用动作，得到 `90` |

## 放置和执行规则

读取全局层请求时全局根须为绝对路径，读取用户层请求时用户主目录须为绝对路径。即使请求放在用户层，执行时也需要绝对路径的全局项目根。

默认执行端只允许本地单次调用。入口动作和组合内部动作都按各自声明处的清单检查；命中该层的 `deployment` 就拒绝调用，不回退到同名本地模块。

内联动作直接写进[设置文件](../README.md#选择设置层和命名配置)。单独写请求时，把设置路径末尾的 `.yaml` 换成 `.jr/`：默认配置用 `settings.jr/`，命名配置用 `profiles/work.jr/`，共用字段用 `.shared.jr/`。

每份请求保存为该目录下的普通 UTF-8 `.yaml` 文件，最大 1 MiB：

- **声明输出**：`provides` 必填，列出可能返回的顶层字段。同目录内每个字段只能由一份请求声明。字段类型和来源限制沿用插件声明。**不能生成凭据字段**，即使只想返回 `from` 引用也应[填写静态引用](../README.md#找到插件和可填字段)。
- **执行请求**：写一个 [`run`](../../dsl/docs/requests.md#单次调用)，可附 `defs`。可用 [`load`](#何时重新取值) 选 `first` 或 `each`。
- **检查结果**：根动作返回对象，可省略字段，不能返回未声明的字段。结果可以包含回调绑定名；[凭据与回调](providers.md)由受信端另行取用。
- **合并结果**：同层普通文件优先于请求，缺省字段由低优先级来源补齐。高层已经替换整个值时跳过低层计算，对象仍要合并子字段。跨字段约束可能需要额外读取关联字段。

对根对象及其 `allOf` 中的 `required`，若本次需要的字段既没有静态值，也没有能提供它的请求，`resolve()` 会在执行动作前报错。请求未返回声明的字段时，合并后仍会检查是否缺项。

例如，缺少必填的凭据引用时，读取整份设置不会先计算质量；若两个字段相互独立，单独读取 `quality` 不要求填写凭据。

## 何时重新取值

一次读取中，同一请求命中多个字段也只执行一次。需要不同取值时机的字段应拆成不同请求。

| `load` | 下一次需要该请求时 |
| --- | --- |
| `first`（默认） | 同一 Settings 实例复用该版本最先成功的结果。尚无结果时，并发读取各自计算、各自返回。失败后可重试。 |
| `each` | 重新执行。 |

`first` 复用的是值，不是动作实现。请求内容改变后，旧计算仍返回给原调用方，但不会填入新版本的缓存。动作可以再次读取同一来源，需有终止条件。实际运行的 JR 动作接着当前[动作调用链](../../actions/docs/binding.md#动作嵌套深度)计层。

## 自行执行取值请求

给 [`createSettings` 或 `createSharedSettings`](development.md#显式提供执行端) 传入第三个参数 `run`，类型为 `RunSettingsRequest`。Settings 决定是否需要取值，并在收到结果后复制 JSON、按声明校验和合并。

- **输入**：`run(request, jrHome)` 收到未展开的 `{run, defs?}` 副本和全局根绝对路径。副本不含 `provides`、`load`，也不携带宿主的调用权限或取消信号。
- **执行**：受信执行端核准请求并绑定目标，按目标契约调用。在 JR 动作中要沿用宿主的子调用，核对完整请求后把[原槽位交给 `ctx.get` 或 `ctx.call`](../../execution/docs/context.md#调用其他动作)，不能传入副本。
- **返回**：异步返回内联字段的值，或文件请求声明范围内的对象。执行失败应抛错；不符合 JSON 或字段契约的结果也会使取值失败。

以下本地函数只接受 `$double` 和数字参数，不需要 `jr.yaml`。

1. 在新的隔离用户目录创建 `.config/jr/settings/@demo/image/settings.yaml`，只写 `quality: {$double: 42}`。
2. 在已[按包安装](development.md#改用-node-包交付)的临时项目中保存 `explicit.mjs`，运行 `node explicit.mjs "<隔离用户目录的绝对路径>"`：

```js
import { createSettings } from "@just-run/settings/explicit";

const home = process.argv[2];
if (!home) throw Error("请传入隔离用户目录");
const context = { home, cwd: home, env: {} };
const image = { id: "@demo/image", fields: { quality: 80, format: "png" } };
async function run(request) {
  const n = request.run.$double;
  if (request.defs !== undefined || typeof n !== "number") throw Error("未核准的请求");
  return n * 2;
}
console.log((await createSettings(image, context).resolve("format")).values.format); // png
console.log((await createSettings(image, context, run).resolve("quality")).values.quality); // 84
```

先输出 `png`，再输出 `84`。省略第二次创建时的 `run` 再读质量，会报缺少 `RunSettingsRequest`，不返回默认值 80。
