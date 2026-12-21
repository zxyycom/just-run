# 把固定组合打包成独立入口

`exports.cli`、`exports.actions` 和命令树的 `call` 都可指向 YAML 组合请求。[默认独立构建](build.md#分发命令树)需要 Bun，要求每份请求只含单个 `run`，不带 `tasks`、`variants` 或 `schedule`。可调用本地 JS/TS 函数、固定组合或直接依赖项目在 `exports.actions` 中公开的相应动作。

构建按当前项目选版，把命令树各目标和固定请求用到的函数编入制品。已嵌入的依赖别名记在 `build.json` 的 `embedded` 中，发行时省去对应运行依赖。其他项目依赖仍须指向发行清单。

命令树和固定组合内嵌的动作可用 `slots`、`callbacks` 和 `uses`。本地准入沿用项目额度，内层调用继承外层约束。选中的动作带 `hosted: true` 或命中 `deployment` 时，构建会指出绑定位置；用 [`openProject()`](../../packages/runtime/README.md) 按部署调用。含 `declaration` 或 `native` 的动作使用[项目内的动态组合](../plugins/binding.md#项目入口)。

**文件输入**：mini 可用 [`input: file`](../../plugins/cli/README.md#用文件或标准输入调用动作) 传数据，但不能直接指向声明了槽位或回调的动作，即使样本中只有普通值。让 `call` 指向固定的 YAML 请求，在请求里写明调用目标，用 `{$input: {}}` 读取文件值。若要让数据文件决定调用哪个动作，保留普通 JR 命令树，用[插件包](package.md)交付。

## 在固定组合中传入回调

在空目录中创建以下三个文件。命令 `size` 用普通槽位 `/args` 取得命令行参数，再把第一个参数传给回调 `/measure`。回调路径本身就是槽位，无需再写入 `slots`。

`jr.yaml`：

```yaml
plugins:
  read:
    module: ./text.mjs#read
    slots: [/args]
    callbacks:
      /measure: {schema: {type: string}, resultSchema: {type: integer}}
  count:
    module: ./text.mjs#count
    schema: {type: string, minLength: 1}
    resultSchema: {type: integer, minimum: 0}
exports:
  cli: {size: ./size.yaml}
```

`size.yaml`：

```yaml
run: {$read: {args: {$input: {}}, measure: {$count: {}}}}
```

`text.mjs`：

```js
export async function read({ args, measure }, ctx) {
  const [text] = await ctx.get(args);
  return ctx.call(measure, text);
}

export const count = text => text.length;
```

运行 `global-jr build`，再运行 `node dist/size.mjs hello`，应输出 `5`。只复制 `size.mjs` 到空目录也能运行。

构建时检查回调目标是否已绑定、表达式是否为单键调用且占位为 `{}`。即使分支未选中，目标也要能打包。普通槽位预检原输入；回调的 `{}` 不参加实参校验。只有执行 `ctx.call` 时才按[回调契约](../plugins/binding.md#回调参数)检查实参（调用方、目标）和结果（目标、调用方）。例如传入空字符串会在 `$count` 的 `schema` 处失败。见[独立打包工作流](../../workflows/build-composition.ts)。
