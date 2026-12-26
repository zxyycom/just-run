# 绑定插件

一个动作接收一个输入值，返回一个结果。在[项目清单](../../../docs/composition/exports.md#给计数函数声明入口)里可以绑定 [JS/TS 函数](#模块与声明)、[YAML 组合](#项目入口)或[本地程序](#原生命令)。要让调用方替换其中一步，先[区分参数、槽位和回调](#把哪些选择留给使用方)。

## 模块与声明

在 `exports.actions` 下声明供其他项目调用的动作。只给本项目用的模块放在 `plugins` 下；即使省略 `exports`，这些绑定也[不对外公开](../../../docs/composition/exports.md#路径与可见性)。

- `count: ./plugins/count.mjs` 使用[默认导出](../../../examples/plugins/count.mjs)。需要 [`key`](#调用位置与查重键)、[`resume` 或 `cancel`](../../execution/docs/context.md#子调用和外部工作) 时，在同一模块中额外导出这些函数。
- `sum: ./math.mjs#add` 只取具名函数 `add`，不带入模块里的其他钩子。`#` 紧跟路径。一个模块可以按不同名字绑定多个函数。

函数接收 `input`，返回 JSON 值或解析为该值的 Promise。要[调用其他动作](../../execution/docs/context.md#调用其他动作)、[调整占用](../../execution/docs/context.md#占用失败与接续)或[报告依赖故障](../../execution/docs/context.md#插件如何报告故障)，使用第二个参数 `ctx`。

命令树直接执行本地函数时，另从 [`ctx.cli`](../../cli/docs/inputs.md#读取调用上下文) 取得调用目录与标准输入。

沿用[加法示例](../../dsl/docs/requests.md#准备加法动作)的 `math.mjs`，或在空目录的 `math.mjs` 写 `export const add = ({ a, b }) => a + b;`。要校验输入和结果，把同目录 `jr.yaml` 中的路径展开成带 `module` 的对象：

```yaml
exports:
  actions:
    sum:
      module: ./math.mjs#add
      schema:
        type: object
        required: [a, b]
        properties:
          a: {type: number}
          b: {type: number}
      resultSchema: {type: number}
```

把 `run: {$sum: {a: 7, b: 2}}` 保存为同目录的 `sum.yaml`。预览也会加载模块，只对受信项目执行：

```sh
global-jr preview sum.yaml
global-jr run sum.yaml
```

预览中 `input.b` 为数字 `2`，运行后首项 `result` 为 `9`。改传 `b: '2'`，输入 `schema` 会在预览时拒绝字符串。`resultSchema` 要等函数返回后才能检查。

按需补充[动作字段](contracts.md#动作字段)或[复用 Schema](contracts.md#复用-schema)。要让别人发现用法，写[输入示例](../../../docs/composition/manifest.md#编写入口示例)，说明副作用和失败时的处理方式。

## 把哪些选择留给使用方

把常用组合做成可以直接调用的入口。需要替换某一步时，约定这一步的输入和结果。例如[笔记项目](../../../examples/command-tree/jr.yaml)的 `transform` 去除首尾空白后，把文字交给 `via` 指定的回调。调用方可以选现成的 `upper`，也可以[提供自己的加书名号动作](../../../examples/command-tree/README.md#把新写的一步留给别人)。

| 使用方要决定什么 | 怎么表达 |
| --- | --- |
| 这次处理哪段文字、选哪个模型 | 传普通参数 |
| 直接给出文字，还是按需从文件读取 | 用[槽位](#嵌套调用与复用)接收值或只读动作，函数用 `ctx.get` 取值 |
| 函数生成请求后，交给谁发送 | 用[回调](#回调参数)约定输入输出，函数用 `ctx.call` 传入运行时生成的请求 |
| 每次都按同一方式组合几个动作 | 把 [YAML 请求导出为一个动作](#项目入口)，或给它配一条命令 |

内部步骤直接用函数调用。其他项目要单独使用某一步时，先把它公开为动作；需要独立维护和交付时，再拆成[单独的项目](../../../docs/composition/exports.md#从另一份清单调用动作)。

试一试：[只改请求里的动作名，切换存储方式](../../../examples/plugin-callbacks.md#换一个存储动作)。

## 嵌套调用与复用

请求中已有完整输入时，用 `slots` 声明普通槽位。比如 `slots: [/text]` 且输入 Schema 要求 `text` 为字符串：

- `text: hello` 直接按字符串校验。`text: {$read: note}` 则先检查 `read` 的绑定和输入 `note`，同时检查外层其他字段。未取用时，不求 `read` 的键，也不执行它。
- 用 `await ctx.get(input.text)` 取值时，才检查只读动作的结果能否作为这里的字符串。若用 `propertyNames` 明确限制可选的 `$动作名`，限制的是调用表达式本身。
- 要调用非只读动作或替换输入，改用 [`ctx.call`](../../execution/docs/context.md#调用其他动作)。只想先选目标、等调用时再传实参，用[回调参数](#回调参数)。

### 动作嵌套深度

根动作算第 1 层，同一条调用链最多 64 层。每进入一个子动作加一层，包括求键时用 `ctx.get` 取用的动作、`ctx.call` 的目标和组合内的子动作。直接读取普通值不计层。第 65 层会在目标求键和执行前报错。

同一动作可以重复进入。比如 `A → B → A` 是 3 层；若 B 同时调用 A 和 C，两者都在第 3 层。若子调用通过[查重键](#调用位置与查重键)命中仍在等待它的祖先调用，JR 会拒绝这次自等待。普通函数的独立上限见 [Node 深度保护器](../../runtime/README.md#限制嵌套深度)。

### 调用位置与查重键

同一批次、项名和嵌套路径标识一个调用位置。按原输入和绑定回到同一位置时沿用原调用。不同位置默认分别执行。

可选的 `key(input, ctx)` 返回 JSON 查重键，同一运行时按动作绑定、版本和键共享在执行的调用或成功结果。项目内的私有动作与使用方的同名动作按声明区分；托管源码和直接包还区分实际实现修订。不同授权范围应隔离运行时。

要让同一轮内共享、下一轮重新读取，把轮次和影响采样的对象等字段纳入键，见[排序示例](../../../examples/service/README.md)。每次都要独立释放的[数据借用](../../runtime/docs/data.md)须分别取得，不能用共享键把两次借用合成一份。

## 回调参数

如果写请求时只知道要调用哪个动作，运行时才有实参，可以用 `callbacks` 按 JSON Pointer 声明回调。路径本身就是槽位。[离线示例](../../../examples/local.yaml)使用数组回调。下面先用单个位置说明，动作声明中的这段配置约定上传动作接收字符串、返回字符串：

```yaml
callbacks:
  /upload: {schema: {type: string}, resultSchema: {type: string}}
```

- **预览**：用 `upload: {$store: {}}` 指定目标。预览检查单键调用表达式、目标绑定和空对象占位。`{}` 不作为实参交给 `store` 校验。回调字段若必填，在调用方的输入 `schema` 中用 `required` 声明。
- **调用**：用 `await ctx.call(input.upload, input.image)` 传入实际值。实参中新增的嵌套调用按目标的槽位识别，在本次调用所属的项目或托管授权范围内解析。
- **返回**：即使目标已返回结果，也要通过[本次回调约定的检查](../../execution/docs/context.md#调用其他动作)。上例只接受字符串。

### 可选回调缺包时

只有提供方[声明的可选包](../../../docs/composition/manifest.md#可选包依赖)确实未安装，且目标位于 `callbacks` 时，才可延后缺包诊断。预检仍检查表达式、空占位和调用方的约束。

`preview` 用 `unverifiedCallbacks` 标明未验证的目标动作、依赖别名和包名。本地可以走不使用该回调的分支。调用它（`ctx.call`）或检查其权限（`ctx.checkPermission`）时会报告缺包。

组合内部的可选回调按声明它的项目判断，调用组合不会让下游取得它的私有绑定。已安装的目标、普通槽位和直接调用仍按通常规则检查。

### 给每次调用单独传参

同一[调用位置](#调用位置与查重键)不能更换实参。例如在同一项里先用 `input.upload` 上传 `"a"`，再用它上传 `"b"`，第二次会因与原位置不一致而失败。

要处理多份素材，给每项各放一个回调：[声明 `/media/*/via`](../../../examples/local.yaml)，在循环中用 `ctx.call(item.via, source)`。

这里 `*` 匹配数组下标，`/media/0/via` 和 `/media/1/via` 是两个位置，可以传不同实参。见[双素材请求](../../../examples/plugin-callbacks.md#给数组中的每项指定回调)。

要试跑完整的单个回调，见[笔记项目换回调](../../../docs/composition/exports.md#从查询结果替换回调)。

## 项目入口

要把多步调用作为一个入口复用，可以让 `exports.actions` 或 `exports.cli` 指向一份 [YAML 请求](../../dsl/docs/requests.md)。组合请求用局部只读动作 `$input` 取得调用者的输入：

| 请求文件由谁启动 | `{$input: {}}` 提供的只读值 |
| --- | --- |
| `exports.actions` 声明的动作 | 调用者传来的那个 JSON 值 |
| `exports.cli` 直接指向的 YAML 命令 | 命令名之后的字符串数组 |
| [命令树](../../cli/README.md)中 `call` 指向的 YAML 请求 | 按签名解析的具名对象，路径和 `-` 仍是字符串；[`argv: true`](../../cli/docs/inputs.md#转交原始参数) 传 `{args: [...]}` |
| `commands` 声明的作者命令 | `{file, args}`，即项目清单路径和参数数组 |

例如 [mdpeek 读取组合](../../../examples/mdpeek/README.md)把调用者传入的 `{file, depth}` 经 `{$input: {}}` 交给 `$docs.read` 的 `source` 槽位，由后者用 `ctx.get` 取值。

内部名字按声明组合的项目解析，嵌套和并发调用各取自己的输入。组合中的单个 `run` 返回根动作结果；`tasks` 或 `variants` 返回逐项结果数组。外层 `global-jr run` 仍把组合结果放在对应项的 `result` 中。

在请求中调用组合动作时，内部动作沿用父运行时的额度、只读限制和显式键复用规则。交付独立制品时，先看[固定组合的适用范围](../../build/docs/composition.md#把固定组合打包成独立入口)。

## 原生命令

已有 Node 脚本只需保留终端用法时，直接[声明命令入口](../../../docs/composition/commands.md#已有命令)。要在请求里复用外部程序的 JSON 结果，在本地动作声明中用 `native` 指定程序名或路径，见[视频尺寸示例](../../../examples/README.md#用已有程序检查视频尺寸)的[动作声明](../../../examples/video-size/tools/jr.yaml)和[调用请求](../../../examples/video-size/editor/check.yaml)。

`native` 直接接受字符串参数数组，适合受信请求。若要让外部用户选择文件，用适配函数限制参数并校验路径。

程序路径含目录时，相对清单定位。JR 在固定 `args` 后追加请求中的字符串数组，不经过 shell。参数中的路径原样传给程序，子进程沿用调用时的工作目录。

程序成功时，动作把标准输出解析成 JSON；标准错误原样转发。成功退出但标准输出不是 JSON 时，动作报错。

非零退出时，`NativeExit` 的 `exitCode` 保留退出码，`output` 保留能解析为 JSON 的标准输出。`global-jr run` 以对应状态退出，把该 JSON 写到标准错误。

`native` 只用于本地运行。要[托管](../../service/docs/operations/management.md#激活项目动作)或[打包](../../build/docs/package.md#交付可组合的插件包)，用 JS/TS 动作适配外部程序，核对目标环境中的程序版本、路径与结果。若程序随项目提供，像[采集示例](../../../examples/service/rank/jr.yaml)那样在 `resources` 列出它，按模块所在目录定位。

连续调用媒体工具时，见[单次与复用 Python 进程](../../native-process/docs/python.md)。

## 嵌入运行时

在已有 JS/TS 进程中调用动作时，先按[运行时接入](../../runtime/docs/assembly.md#嵌入运行时)确定由谁创建和关闭运行时。多次调用共用连接时，由应用[管理插件实例](../../runtime/docs/lifecycle.md)。需要从独立进程接入时，查[客户端用法](../../service/docs/clients/python-rust.md)。
