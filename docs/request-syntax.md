# 请求语法

请求回答“这次调用谁，传什么”。本地动作来自[项目清单](projects.md#项目清单)或[本地配置](projects.md#直接绑定模块)，托管请求使用[服务端启用的动作名](hosting.md#激活项目动作)。输入约定见[动作声明](plugins.md#模块与声明)。用现成项目试跑见[笔记示例](../README.md#运行第一个动作)。

## 文件格式

请求和本地配置支持 `.yaml`、`.yml` 和 `.json`；自动发现的项目清单固定叫 `jr.yaml`。每份文件最多 1 MiB，使用单文档 YAML 1.2 或 JSON。对象键必须是唯一的字符串。不要用 YAML 锚点、别名或显式标签。数字样式的名字写成 `'01'`，以 `#` 开头的引用也要加引号。

## 路径与标准输入

`run`、`preview` 和 `batch submit` 都按位置区分请求文档和字符串。其他命令还要看输入声明：

| 写法 | 调用方读到什么 |
| --- | --- |
| `global-jr run -` | 从 stdin 读一份带 `run` 或 `tasks` 的请求文档 |
| `global-jr run count -` | 把单个字符 `-` 传给接收字符串的 `count`，不读 stdin |
| [`input: file` 命令](../plugins/cli/README.md#用文件或标准输入调用动作)的文档参数为 `-` | 从 stdin 读动作输入，不套请求外层 |
| [`inputFields`](../plugins/cli/README.md#声明输入字段) 中 `text` 或 `file` 字段为 `-` | 分别读取 UTF-8 文本或原始字节，允许空文本或零字节文件 |
| `batch submit --inputs` 的槽位中有 `{$file: '-'}` | 从 stdin 读附件字节，请求本身须来自文件 |

stdin 文档用 UTF-8 编码，按字节计最多 1 MiB，零字节不是文档。一次调用只能有一个 stdin 读者。能预先判定的冲突在打开流前拒绝；读完 stdin 文档才发现内部字段还要读流时，拒绝第二次读取。文件字段要引用名为 `-` 的文件，写 `./-`。

**相对路径**：请求文件名、直接参数、选项和 stdin 文档中的路径默认以调用目录为准。从文件读文档时，JR 以文档所在目录解析其中声明的路径。普通业务字符串按原值传递；服务侧路径按目标动作约定的根目录解释。

结构化命令声明 `baseDir: directory` 时，先相对该值的来源定位目录。文档内的 `baseDir` 只影响文档字段；命令行显式提供的 `baseDir` 覆盖文档值，也适用于命令行路径字段。

### 托管附件

假设服务的 `show` 动作声明了槽位 `/src` 并接受 `{sha256, size}`。将下列请求保存为 `jobs/request.yaml`：

```yaml
run:
  $show:
    src: {$file: {baseDir: media, path: a.png}}
```

`batch submit` 只在展开后可到达的调用槽位解释 `$file`。本例的 `baseDir` 只影响这一项，读取 `jobs/media/a.png`；改写为 `{$file: a.png}` 则读取 `jobs/a.png`。普通业务对象里的同名字段仍是数据。

按[传入文件与取件](hosting.md#传入文件与取件)核准实际路径和目标服务后，才可用 `--inputs` 补件。服务已有可用的内容引用时直接传值。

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

将下文的普通加法请求保存为 `sum.yaml`，在这个目录执行 `global-jr preview sum.yaml` 核对，再用 `global-jr run sum.yaml` 运行。预览也会加载模块。[同批前置关系](#同批前置关系)另用计数动作，[组合资源示例](#组合资源)另用带额度的配置。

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

`original` 得到 9，`larger` 得到 12。预览中 `larger` 的 `sources["/a"]` 指向 `/run/$sum/a`，`sources["/b"]` 指向 `/variants/larger/b`。`sources` 用输入中的路径标明每个值来自请求的哪里。托管时，用 `original`、`larger` 这样的变体名声明[同批前置关系](#同批前置关系)。

## 逐项指定动作

用非空数组 `tasks` 取代顶层 `run` 和 `variants`。每项只写 `id` 和 `run`，可以选择不同动作。这个例子只需 `sum`：

```yaml
tasks:
  - id: first
    run: {$sum: {a: 7, b: 2}}
  - id: second
    run: {$sum: {a: 1, b: 3}}
```

结果为 `[{"id":"first","result":9},{"id":"second","result":4}]`。`tasks` 的 `id` 和 `variants` 的键都是项名：区分大小写、组内唯一、非空且无首尾空白。动作输入里的 `id` 是业务字段。书写顺序不规定执行顺序，也不会把上一项的结果传给下一项。托管时可声明[同批前置关系](#同批前置关系)。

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

共享池由执行环境定义：本地在 `jr.yaml` 或[本地配置](projects.md#直接绑定模块)中写 `limits`，托管时由服务[首次启动](hosting.md#本机示例)的 `init.limits` 建立。动作的 `uses` 声明初始用量。请求只能增加约束，不能创建共享池。

可选的 `schedule` 与 `run` 或 `tasks` 并列，不写在单项里。以下是[计数请求](../examples/batch.yaml)中的调度部分，配合[共享额度配置](../examples/managed.yaml)使用：

```yaml
schedule: {limits: {cpu: 1}, priority: 10}
```

- `schedule.limits` 按共享池名限制本批。例中每项占 1 份 CPU，共享上限为 2，本批最多同时占 1 份。上限用非负安全整数，用量用正安全整数。
- `schedule.priority` 是安全整数，默认 0。初次派发和[运行中排队](plugins.md#占用失败与接续)共同竞争，能满足的申请中优先级高者先得，同级按申请登记顺序，不抢占运行项。

**容量与余量不同**。换算后的初始需求超过共享或批内任一上限就失败；未超限但余量不足才等归还。容量为零时不能新增正用量。临时停发用[暂停额度](hosting.md#管理服务)，旧单升级见[升级和回退](hosting.md#升级和回退)。

预检会拒绝无查重键的根动作的超限需求。带键动作可能复用已有调用，嵌套动作也可能不执行；实际新申请时仍要检查容量。预览通过不代表已获配。

`schedule` 控制本批如何执行，不会定时发起下一批。`scheduler` 仅供 `global-jr batch submit` [选择服务连接](hosting.md#准备与连接)，不能传给 `preview`、`run` 或服务动作的内层请求。定时或按状态产生新请求，见[自动触发](hosting.md#自动触发)。

### 同批前置关系

要让一项等到另一项成功或结束，在托管请求顶层写 `schedule.relations`。**键写谁要等，数组写等谁**。例如 `first: {dependsOn: [prepare]}` 表示 `first` 等 `prepare` 成功。

| 等待条件 | 前置项满足什么条件 | 前置项失败或确认取消时 |
| --- | --- | --- |
| `dependsOn` | 全部成功 | 立即阻断等待方，无需等其余项结束 |
| `observes` | 全部确认结束 | 该项算作已结束，继续等其余项 |

两个字段都可选。服务只在全部条件满足后才按额度和优先级调度该项。未声明前置的项照常调度。关系只控制派发时机，不延长资源占用，也不传递结果或错误。要按需取只读动作的结果，见[嵌套调用](plugins.md#嵌套调用与复用)。

- 双方都用同批展开后的顶层项名（`tasks` 的 `id` 或 `variants` 的键），可以引用写在后面的项。组合动作整体算一项，内部请求不能声明 `schedule.relations`。
- 预览和服务接管都校验项名和关系。每个等待方的两个数组合起来，任一前置项最多出现一次。项名必须存在，不能引用自身，两类关系合起来也不能成环。

#### 离线预览计数示例

将下面的请求保存为工作目录下的 `relations.yaml`。每一步都用 `count` 统计各自输入的长度，`cleanup` 只模拟清理。

```yaml
schedule:
  relations:
    first: {dependsOn: [prepare]}
    second: {dependsOn: [prepare]}
    cleanup: {dependsOn: [prepare], observes: [first, second]}
    next: {dependsOn: [first, second, cleanup]}
tasks:
  - {id: prepare, run: {$count: go}}
  - {id: first, run: {$count: hello}}
  - {id: second, run: {$count: 'world!'}}
  - {id: cleanup, run: {$count: end}}
  - {id: next, run: {$count: next}}
```

从本版 README 所在目录复制 [`examples/managed.yaml`](../examples/managed.yaml) 和 [`examples/plugins/count.mjs`](../examples/plugins/count.mjs) 到工作目录，保留相对路径。已有同版文件可复用。在工作目录运行：

```sh
global-jr preview --config examples/managed.yaml relations.yaml
```

在预览数组中按 `id` 核对 `dependsOn` 和 `observes`，未设置的条件显示为 `[]`：

- `prepare` 的两个数组都为空。它成功后，`first` 和 `second` 可以并行。
- `cleanup` 要求 `prepare` 成功，并等 `first` 和 `second` 都结束。
- `next` 要求两项工作和清理都成功。若只写 `dependsOn: [cleanup]`，即使某项工作失败，清理成功后也能继续。

预览使用本地动作声明。执行这份计划时要[整批提交给服务](hosting.md#一次提交有前置关系的任务)，本地 `run` 不执行带 `relations` 的请求。

### 组合资源

要让一次加法同时计入 CPU 和内存，沿用[加法示例](#准备加法动作)的 `math.mjs`，在同目录新建 `pool.yaml`：

```yaml
limits: {cpu: 2, memory: 16}
plugins:
  sum: {module: "./math.mjs#add", uses: {cpu: 1}}
```

把请求保存为 `limited.yaml`：

```yaml
schedule:
  resources:
    calc: {cpu: 1, memory: 8}
  map: {cpu: calc}
  limits: {memory: 8}
run: {$sum: {a: 7, b: 2}}
variants: {original: {}, larger: {b: 5}}
```

运行 `global-jr preview --config pool.yaml limited.yaml` 核对两项，再用 `global-jr run --config pool.yaml limited.yaml` 得到 9 和 12。每项需要 1 份 CPU 和 8 份内存，本批最多同时执行一项。只把请求中的内存上限改成 7，预览就会报初始额度不足。

- `resources` 定义一份组合所需的各项份额。组合可嵌套，汇入同一池的份额累加。有同名共享池时还计入自身；没有时只是别名，如 `calc`，只能用于组合内部或映射目标。
- `map` 对动作提出的每个需求名只映射一次，组合内部的 `cpu` 仍指原池。`uses`、映射来源和批内上限都要用共享池名。映射目标展开后必须保留原池；改成 `calc: {memory: 8}` 会因绕过 CPU 被拒绝。倍率必须是正安全整数；未知引用、循环、空别名或换算溢出也会报错。

同一调用按登记时的映射[调整占用](plugins.md#占用失败与接续)，按已记账的实际份额归还。另一个批次可选不同映射，仍竞争同一环境的共享池。[同键复用](plugins.md#嵌套调用与复用)已有调用不会按新批的映射再扣一次。
