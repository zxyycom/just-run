# 请求语法

请求回答“这次调用谁，传什么”。本地动作来自[项目清单](projects.md#项目清单)或[本地配置](projects.md#直接绑定模块)，托管请求使用[服务端启用的动作名](hosting.md#激活项目动作)。输入约定见[动作声明](plugins.md#模块与声明)。用现成项目试跑见[笔记示例](../README.md#运行第一个动作)。

## 文件格式

请求和本地配置支持 `.yaml`、`.yml` 和 `.json`；自动发现的项目清单固定叫 `jr.yaml`。每份文件最多 1 MiB，使用单文档 YAML 1.2 或 JSON。对象键必须是唯一的字符串。不要用 YAML 锚点、别名或显式标签。数字样式的名字写成 `'01'`，以 `#` 开头的引用也要加引号。

## 准备加法动作

要运行下文的加法示例，先声明动作 `sum`。在空目录里准备两个文件。先把普通函数写入 `math.mjs`：

```js
export function add({a, b}) {
  return a + b;
}
```

在 `jr.yaml` 里把函数导出为动作 `sum`：

```yaml
exports:
  actions:
    sum: ./math.mjs#add
```

任选下文一段完整请求保存为 `sum.yaml`，在这个目录执行 `global-jr preview sum.yaml` 核对，再用 `global-jr run sum.yaml` 运行。预览也会加载模块。

## 单次调用

`run` 下只写一个 `$动作名: 输入`。输入是一个 JSON 值，可以是对象、数组或标量。单次调用的项名为 `default`。调用依赖的具名动作用 `$lib.sum`；提供方指定了[默认动作](projects.md#包依赖与默认动作)时，`$lib` 调用该默认动作。

```yaml
run:
  $sum: {a: 7, b: 2}
```

**字符串简写**：`preview` 和 `run` 接收一个位置参数时把它当作请求文件路径；两个位置参数分别是动作名（不带 `$`）和原样字符串。`--config`、`--version` 等选项放在第一个位置参数之前。例如，复制 [`examples/local.yaml`](../examples/local.yaml) 和 `examples/plugins/` 到工作目录，保留原布局，运行：

```sh
global-jr run --config examples/local.yaml count --help
```

[这里的 `count`](../examples/local.yaml) 接收字符串，等价请求为 `run: {$count: "--help"}`，结果为 `6`。笔记项目的 [`count`](../examples/command-tree/count.yaml) 接收对象，要用请求文件。`global-jr run count title.json` 传的是字符串 `title.json`。要直接读入数据文件或标准输入，用声明了 [`input: file` 的命令](../plugins/cli/README.md#用文件或标准输入调用动作)，文件里只放动作输入。

## 同一动作的多组输入

`variants` 是与 `run` 并列的非空对象。每项用自己的差异覆盖模板，二者的输入都须为对象。模板本身不执行。

```yaml
run:
  $sum: {a: 7, b: 2}
variants:
  original: {}
  larger: {b: 5}
```

`original` 得到 9，`larger` 得到 12。预览中 `larger` 的 `sources["/a"]` 指向 `/run/$sum/a`，`sources["/b"]` 指向 `/variants/larger/b`。`sources` 用输入中的路径标明每个值来自请求的哪里。

## 逐项指定动作

用非空数组 `tasks` 取代顶层 `run` 和 `variants`。每项只写 `id` 和 `run`，可以选择不同动作。这个例子只需 `sum`：

```yaml
tasks:
  - id: first
    run: {$sum: {a: 7, b: 2}}
  - id: second
    run: {$sum: {a: 1, b: 3}}
```

结果为 `[{"id":"first","result":9},{"id":"second","result":4}]`。`tasks` 的 `id` 和 `variants` 的键都是项名：区分大小写、组内唯一、非空且无首尾空白。动作输入里的 `id` 是业务字段。书写顺序不规定执行顺序，也不会把上一项的结果传给下一项。

## 引用与合并

顶层 `defs` 存放具名片段。请求的 `$ref` 只取当前请求的数据，可用在动作输入或 `variants` 的差异中。不能像 [`jr.yaml` 的声明](projects.md#复用声明)那样跨文件取值，也不能引用另一次调用的结果。例如：

```yaml
defs:
  base: {a: 7, b: 2}
run:
  $sum:
    $merge:
      - {$ref: '#/defs/base'}
      - {a: 10}
```

`sum` 收到 `{"a":10,"b":2}`。两种操作都在执行前展开，`$ref` 或 `$merge` 必须是所在对象唯一的键。

- `$ref` 按当前文档内的 JSON Pointer 取值。路径段中的 `~` 写作 `~0`，`/` 写作 `~1`。无效路径、循环引用或展开超限会报错；未使用的定义也会检查。
- `$merge` 接受非空数组，从左到右递归合并普通对象。数组和标量由右侧整体替换；`null` 是值，不删除字段。`variants` 用同一规则覆盖模板。预览中的 `sources` 指向最终保留下来的值的来源。

**内层请求独立展开**。[服务客户端](hosting.md#用动作提交和查询)的 `request` 动作声明了 `opaque: [/request]`。外层不展开该字段中的 `$ref` 和 `$merge`；用合并或变体改写该字段时整体替换。内层的 `#/defs/base` 取内层请求自己的 `defs.base`，合并按服务提供的槽位解释。其他动作仅将字段取名为 `request` 不会改变展开规则。

**请求里的字符串不作引用**。例如 `$/defs/base` 和 `$base` 都是文本，取上面的对象要写 `{$ref: '#/defs/base'}`。`run` 下的键 `$sum` 指定动作。嵌套的 `$动作名` 只有在插件声明的[槽位](plugins.md#嵌套调用与复用)和[回调](plugins.md#回调参数)里才表示调用，合并时整体替换。组合入口里的 [`$input`](plugins.md#项目入口) 由调用方提供。

请求和结构化示例中的 `{cli}`、`{name}` 都是普通文本。占位符只用于[命令帮助的文本模板](../plugins/cli/README.md#给命令写帮助和示例)和[手写的入口示例](projects.md#查公开入口)。

## 调度

可选的 `schedule` 与 `run` 或 `tasks` 并列。以下是[计数请求](../examples/batch.yaml)中的调度部分，配合[共享额度配置](../examples/managed.yaml)使用：

```yaml
schedule: {limits: {cpu: 1}, priority: 10}
```

- `schedule.limits` 按已声明的共享额度名限制本批。共享上限和批内上限均为非负安全整数；动作的初始占用 `uses` 为正安全整数。本地运行不能临时调高上限，单项初始需求超过有效上限时报错。
- `schedule.priority` 是安全整数，默认 0。多批竞争时，优先派发可运行且优先级较高的项，不抢占运行项。

`schedule` 控制本批如何执行，不会定时发起下一批。`scheduler` 仅供 `global-jr batch submit` [选择服务连接](hosting.md#准备与连接)，不能传给 `preview`、`run` 或服务动作的内层请求。定时或按状态产生新请求，见[自动触发](hosting.md#自动触发)。
