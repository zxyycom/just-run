# 请求语法

请求指定本次调用的动作和输入。本地从[项目清单](../projects/create.md#项目清单)或[本地配置](../projects/create.md#直接绑定模块)取动作，托管请求使用[服务端启用的动作名](../hosting/management.md#激活项目动作)。先[查公开入口](../projects/create.md#查公开入口)确定输入，或从下面的加法示例开始。

一份请求选一种写法：单次调用用 [`run`](#单次调用)；同一动作只改几个字段，在 `run` 旁加 [`variants`](#同一动作的多组输入)；逐项选择动作或传不同类型的输入，用 [`tasks`](#逐项指定动作)。三种写法都能[复用数据](#引用与合并)和[限制资源](#调度)。

## 文件格式

请求和本地配置支持 `.yaml`、`.yml` 和 `.json`；自动发现的项目清单固定叫 `jr.yaml`。每份文件最多 1 MiB，使用单文档 YAML 1.2 或 JSON。对象键必须是唯一的字符串。不要用 YAML 锚点、别名或显式标签。数字样式的名字写成 `'01'`，以 `#` 开头的引用也要加引号。

用 UTF-8 保存下文的 YAML。通过管道传请求时用单引号保护 `$`，见[标准输入示例](inputs.md#路径与标准输入)。

## 准备加法动作

先[准备 JR](../installation/start.md#运行-jr)。在空目录新建 `math.mjs`：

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

这份清单直接绑定函数。需要校验 `a`、`b` 是否为数字时，改用[带输入与结果约束的声明](../plugins/binding.md#模块与声明)。

## 单次调用

`run` 下只写一个 `$动作名: 输入`。输入是一个 JSON 值，可以是对象、数组或标量。单次调用的项名为 `default`。

调用依赖的具名动作用 `$lib.sum`；提供方指定了[默认动作](../projects/create.md#包依赖与默认动作)时，`$lib` 调用该默认动作。

```yaml
run:
  $sum: {a: 7, b: 2}
```

将上面的请求保存为[加法项目](#准备加法动作)中的 `sum.yaml`。`preview` 和 `run` 都会加载模块，只在受信项目中使用。在加法目录运行：

```sh
global-jr preview sum.yaml
global-jr run sum.yaml
```

核对预览首项的 `action` 是 `sum`、`input` 是 `{"a":7,"b":2}`。运行结果为 `[{"id":"default","result":9}]`。下文的批量和合并示例可分别保存为请求文件，把两条命令中的文件名一同换掉。

### 直接传字符串

动作只接收一个字符串时，可以省去请求文件。下面改用[本地配置里的 `count`](../projects/create.md#直接绑定模块)。按链接准备副本，回到含 `examples/` 的工作目录运行：

```sh
global-jr run --config examples/local.yaml count --help
```

这里的 `--help` 是输入，等价于 `run: {$count: "--help"}`，结果是 `6`。要看命令帮助，单独执行 `global-jr run --help`。

[笔记项目的 `count`](../../examples/command-tree/jr.yaml) 接收对象。在 `examples/command-tree/` 对比：

- `jr notes count "Quick start"` 把标题装进 `text` 字段，等价的请求是 `global-jr run count.yaml`。
- `global-jr run count "Quick start"` 直接传字符串，过不了对象校验。

文件名、`-` 和标准输入的区别见[输入方式](inputs.md#路径与标准输入)。

## 同一动作的多组输入

回到[加法项目](#准备加法动作)。`variants` 是与 `run` 并列的非空对象。每项用自己的差异覆盖模板，二者的输入都须为对象。模板本身不执行。

```yaml
run:
  $sum: {a: 7, b: 2}
variants:
  original: {}
  larger: {b: 5}
```

`original` 得到 9，`larger` 得到 12。预览中 `larger` 的 `sources["/a"]` 指向 `/run/$sum/a`，`sources["/b"]` 指向 `/variants/larger/b`。`sources` 用输入中的路径标明每个值来自请求的哪里。

托管时，用 `original`、`larger` 这样的变体名声明[同批前置关系](scheduling.md#同批前置关系)。

## 逐项指定动作

用非空数组 `tasks` 取代顶层 `run` 和 `variants`。每项只写 `id` 和 `run`，可以选择不同动作。这个例子只需 `sum`：

```yaml
tasks:
  - id: first
    run: {$sum: {a: 7, b: 2}}
  - id: second
    run: {$sum: {a: 1, b: 3}}
```

结果为 `[{"id":"first","result":9},{"id":"second","result":4}]`。`tasks` 的 `id` 和 `variants` 的键都是项名：区分大小写、组内唯一、非空且无首尾空白。动作输入里的 `id` 是业务字段。

书写顺序不规定执行顺序，也不会把上一项的结果传给下一项。托管时可声明[同批前置关系](scheduling.md#同批前置关系)。

## 引用与合并

顶层 `defs` 存放具名片段。请求的 `$ref` 只取当前请求的数据，可用在动作输入或 `variants` 的差异中。不能像 [`jr.yaml` 的声明](../projects/manifest.md#复用声明)那样跨文件取值，也不能引用另一次调用的结果。例如：

```yaml
defs:
  base: {a: 7, b: 2}
run:
  $sum:
    $merge:
      - {$ref: '#/defs/base'}
      - {a: 10}
```

`sum` 收到 `{"a":10,"b":2}`，结果为 `12`。两种操作都在执行前展开，`$ref` 或 `$merge` 必须是所在对象唯一的键。

- `$ref` 按当前文档内的 JSON Pointer 取值。路径段中的 `~` 写作 `~0`，`/` 写作 `~1`。无效路径、循环引用或展开超限会报错；未使用的定义也会检查。
- `$merge` 接受非空数组，从左到右递归合并普通对象。数组和标量由右侧整体替换；`null` 是值，不删除字段。`variants` 用同一规则覆盖模板。预览中的 `sources` 指向最终保留下来的值的来源。

### 内层请求独立展开

[服务客户端](../hosting/batch-actions.md)的 `request` 动作声明了 `opaque: [/request]`。外层不展开该字段中的 `$ref` 和 `$merge`；用合并或变体改写该字段时整体替换。内层的 `#/defs/base` 取内层请求自己的 `defs.base`，合并按服务提供的槽位解释。其他动作仅将字段取名为 `request` 不会改变展开规则。

### 区分字符串与调用

请求里的字符串不作引用。例如 `$/defs/base` 和 `$base` 都是文本，取上面的对象要写 `{$ref: '#/defs/base'}`。`run` 下的键 `$sum` 指定动作。嵌套的 `$动作名` 只有在插件声明的[槽位](../plugins/binding.md#嵌套调用与复用)和[回调](../plugins/binding.md#回调参数)里才表示调用，合并时整体替换。组合入口里的 [`$input`](../plugins/binding.md#项目入口) 由调用方提供。

请求和结构化示例中的 `{cli}`、`{name}` 都是普通文本。占位符只用于[命令帮助的文本模板](../../plugins/cli/README.md#给命令写帮助和示例)和[手写的入口示例](../projects/manifest.md#编写入口示例)。

## 调度

共享池由执行环境定义：本地在 `jr.yaml` 或[本地配置](../projects/create.md#直接绑定模块)中写 `limits`，托管时由服务[首次启动](../hosting/batches.md#本机示例)的 `init.limits` 建立。[动作的 `uses`](../plugins/contracts.md#动作字段) 声明初始用量。请求只能增加约束，不能创建共享池。

可选的 `schedule` 与 `run` 或 `tasks` 并列，不写在单项里。只接受以下字段：

| 目的 | 字段 |
| --- | --- |
| 限制本批可同时占用的份额 | `limits`：共享池名 → 非负安全整数。动作的用量是正安全整数 |
| 一次调用同时占用多个池 | [`resources` 和 `map`](scheduling.md#组合资源) |
| 等同批指定项成功或结束 | [`relations`](scheduling.md#同批前置关系)：可[离线预览](scheduling.md#离线预览计数示例)，执行时整批交给服务 |

例如，[计数请求](../../examples/batch.yaml)配合[共享额度配置](../../examples/managed.yaml)使用。每项占 1 份 CPU，共享上限为 2，下面的设置使本批一次最多执行一项：

```yaml
schedule: {limits: {cpu: 1}}
```

按[本地示例](../../examples/README.md#在当前进程调度)试跑，先核对计数结果，再降低本批上限，观察预览何时拒绝请求。

**容量与余量不同**。换算后的初始需求超过共享或批内任一上限就失败；未超限但余量不足才等归还。容量为零时不能新增正用量。临时停发用[暂停分配](../hosting/limits.md#调额与暂停分配)。

预检会拒绝无查重键的根动作的超限需求。带键动作可能复用已有调用，嵌套动作也可能不执行；实际新申请时仍要检查容量。预览通过不代表已获配。

同一执行环境中，初次派发和[运行中排队](../plugins/usage.md#排队与撤销)共用队列。新申请默认排尾；队首受阻时，后面的申请可以先获配。托管时，管理员可[改序或让旧项等待新批结算](../hosting/queue.md)。

`schedule` 控制本批如何执行。定时或按状态产生新请求，见[自动触发](../hosting/events.md#自动触发)。`scheduler` 仅供 `global-jr batch submit` [选择服务连接](../hosting/batches.md#准备与连接)，不能传给 `preview`、`run` 或服务动作的内层请求。
