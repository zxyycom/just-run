# 声明动作契约

先[绑定模块并预览输入](binding.md#模块与声明)。按需要在动作名下增加字段；没有输入约束时可以只写模块路径。

在声明目录运行 [`global-jr show <动作名> --kind action --in .`](../../../docs/composition/exports.md#查公开入口) 核对公开契约。要从使用方查直接依赖的动作，填原动作名并加 [`--from <别名>`](../../manager/docs/query.md#区分提供方和使用方)。查询不加载动作实现。

## 动作字段

| 配置 | 作用 |
| --- | --- |
| `module` | 指向默认导出、`路径#具名函数` 或 [YAML 组合](binding.md#项目入口)。本地外部程序改用 [`native` 和 `args`](binding.md#原生命令) |
| `version` | 动作默认沿用项目版本，源码项目未指定时为 `local`。托管时，源码联调、直接包与发行版的[选版和重载规则](../../service/docs/operations/management.md#激活项目动作)不同 |
| `schema`、`resultSchema` | 分别校验输入与产出，替换输入时再校验一次。动作与回调都可[复用 Schema](#复用-schema) |
| `slots` | 声明[嵌套调用](binding.md#嵌套调用与复用)的位置，如 `/media/*/from`。槽外的 `$动作名` 按数据传递 |
| `callbacks` | 声明[回调槽位](binding.md#回调参数)，分别约束运行时传入的实参和返回值 |
| `readOnly` | 标明只读动作，允许 [`ctx.get` 取值](../../execution/docs/context.md#调用其他动作) |
| `opaque` | 声明由接收方解释的数据。例如 `opaque: [/request]` 让外层[不展开内层请求的引用与合并](../../dsl/docs/requests.md#内层请求独立展开)。它不声明调用槽，也不免除输入校验 |
| `uses` | 按[共享池名](../../execution/docs/scheduling.md#限制本批用量)声明执行开始时的占用；嵌套调用同样生效。分阶段申请或归还见[占用、失败与接续](../../execution/docs/context.md#占用失败与接续) |
| `hosted` | 项目动作写 `true` 时必须配置 [`deployment`](../../../docs/composition/invocation.md#将原命令绑定到实例)。未绑定时允许在本地执行才省略此项 |
| `declaration` | 在打包或构建时[从类型生成帮助和校验规则](#从声明生成帮助和校验规则) |

`slots` 和 `opaque` 使用相对输入的 JSON Pointer 数组；`callbacks` 以指针为键。每条路径以 `/` 开头，字段名中的 `~` 写成 `~0`、`/` 写成 `~1`。

对数组用 `*` 匹配所有下标。例如[离线输入声明](../../../examples/local.yaml)中的 `/media/*/via` 指向每一项的 `via`。

### 不用项目清单时

[本地 `--config`](../../local/README.md#直接绑定模块) 的每个 `plugins` 表项只接受模块路径或带 `module` 的对象。对象可另写 `version`、`schema`、`resultSchema`、`readOnly`、`slots`、`callbacks`、`opaque` 和 `uses`。

在应用内直接传函数时用[代码装配](../../runtime/docs/assembly.md#纯代码装配与释放)。

## 复用 Schema

以[加法动作](binding.md#模块与声明)为例，在 `jr.yaml` 顶层添加以下定义，将 `exports.actions.sum` 中的整个 `schema` 字段替换为 `schema: $/defs/pair`：

```yaml
defs:
  pair:
    type: object
    required: [a, b]
    properties:
      a: {$ref: '#/$defs/number'}
      b: {$ref: '#/$defs/number'}
    $defs:
      number: {type: number}
```

JR 取出整个 `pair` 就停止展开。这里的 `$ref` 由 JSON Schema 解释，起点是 `pair`，不是 `jr.yaml`。

契约也可以是项目内的 JSON 或 YAML 文件（`schema: ./pair.json`），或[文件中的一个字段](../../../docs/composition/manifest.md#复用声明)。内联、外置和[声明生成](#从声明生成帮助和校验规则)的契约都按同一规则校验。`resultSchema` 和回调的两份 Schema 用法相同。

整份回调约定也可以复用。例如在 `defs` 中写 `send: {schema: $/defs/pair, resultSchema: {type: number}}`，
在接收回调的动作中写 `callbacks: {/via: $/defs/send}`。

## 从声明生成帮助和校验规则

在动作的 `module` 旁写 `declaration: {file: ./input.d.ts, export: GenerateInput}`。`file` 相对项目清单，`export` 是输入类型的导出名。

`declaration` 与手写 `schema`、`slots`、`callbacks` 互斥。`pack` 打包或 `build` 构建公开动作时，从 `.ts` 或 `.d.ts` 生成这些字段和 `help`。直接引用作者源码不会触发生成。

按[声明示例](../../../examples/plugin-callbacks.md#从声明构建发行版)接入制品后再查入口和预览请求。要在 mini 命令树或固定组合中内嵌动作，见[构建限制](../../build/docs/composition.md#把固定组合打包成独立入口)。
