# 请求语法

请求回答“这次调用谁，传什么”。动作来自[项目清单](projects.md#项目清单)或[本地配置](projects.md#直接绑定模块)，动作接受哪些字段由[插件](plugins.md#模块与声明)决定。除[调度片段](#调度)外，示例沿用[首页项目](../README.md#运行第一个动作)的 `sum` 动作，每段完整请求可单独保存为 `sum.yaml`。在该项目中执行 `jr preview sum.yaml` 核对，再用 `jr run sum.yaml` 运行。

## 文件格式

请求和本地配置支持 `.yaml`、`.yml` 和 `.json`；自动发现的项目清单固定叫 `jr.yaml`。每份文件最多 1 MiB，使用单文档 YAML 1.2 或 JSON。对象键必须是唯一的字符串。不要用 YAML 锚点、别名或显式标签。数字样式的名字写成 `'01'`，以 `#` 开头的引用也要加引号。

## 单次调用

`run` 下只写一个 `$动作名: 输入`。输入是一个 JSON 值，可以是对象、数组或标量。单次调用的项名为 `default`。

```yaml
run:
  $sum: {a: 7, b: 2}
```

若动作接收字符串，`jr run count hello` 等价于运行 `run: {$count: hello}`；`preview` 也有同样的简写。快捷调用中名字不带 `$`，第二个参数总是字符串，`42` 不会变成数字。只有一个位置参数时，`jr` 将它当作请求文件路径。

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

可选的顶层 `defs` 是存放具名数据的对象。用 `$ref` 引用本文件中的值，用 `$merge` 依次叠加多份输入：

```yaml
defs:
  base: {a: 7, b: 2}
run:
  $sum:
    $merge:
      - {$ref: '#/defs/base'}
      - {a: 10}
```

`sum` 收到 `{"a":10,"b":2}`。这两个操作在执行前展开，各自必须独占一个对象。

- `$ref` 只接受文档内的 JSON Pointer，路径段中的 `~` 写作 `~0`，`/` 写作 `~1`。引用必须存在，不能循环。它引用的是声明的数据，不能读取运行结果。
- `$merge` 接受非空数组，从左到右递归合并普通对象。数组、标量和调用表达式整体替换；`null` 是值，不删除字段。`variants` 使用同一覆盖规则。
- 嵌套的 `$动作名` 只在插件声明的[槽位](plugins.md#嵌套调用与复用)和[回调](plugins.md#回调参数)里表示调用；其他位置按数据传递。组合入口里的 [`$input`](plugins.md#项目入口) 由调用方提供。

## 调度

可选的 `schedule` 与 `run` 或 `tasks` 并列。以下是[计数请求](../examples/batch.yaml)中的调度部分，配合[共享额度配置](../examples/managed.yaml)使用：

```yaml
schedule: {limits: {cpu: 1}, priority: 10}
```

- `schedule.limits` 按已声明的共享额度名限制本批。共享上限和批内上限均为非负安全整数；动作的初始占用 `uses` 为正安全整数。本地运行不能临时调高上限，单项初始需求超过有效上限时报错。
- `schedule.priority` 是安全整数，默认 0。多批竞争时，优先派发可运行且优先级较高的项，不抢占运行项。

本地请求只接受上面的顶层字段。另一个字段 `scheduler` 仅供 `jr submit` [选择服务连接](hosting.md#准备与连接)，不能传给 `preview` 或 `run`。
