# 把固定组合打包成独立入口

`exports.cli`、`exports.actions` 和命令树的 `call` 都可指向 YAML 组合请求。[独立构建](artifacts.md#分发命令树)要求每份请求只含单个 `run`，不带 `tasks`、`variants` 或 `schedule`。

可调用本地 JS/TS 函数、固定组合或直接依赖项目在 `exports.actions` 中公开的动作。

构建沿选中入口的调用解析依赖，把命令树和固定请求用到的函数编入制品。挂载命令按提供方的清单解析调用目标。已嵌入的依赖别名记入 `build.json` 的 `embedded`，供[发布](artifacts.md#构建与发布)核对。

命令树和固定组合内嵌的动作可用 `slots`、`callbacks` 和 `uses`。本地准入沿用项目额度，内层调用继承外层约束。

选中的动作带 `hosted: true` 或命中 `deployment` 时，构建会指出绑定位置；用 [`openActions()`](../../runtime/README.md) 按部署调用。含 `declaration` 或 `native` 的动作使用[项目内的动态组合](../../actions/docs/binding.md#项目入口)。

固定组合用 `{$input: {}}` 取得[调用方传入的值](../../actions/docs/binding.md#项目入口)。需要读取文件或管道时，用[本地命令函数](../../cli/docs/inputs.md#用文件或标准输入调用动作)处理输入。

## 在固定组合中传入回调

准备 Bun，在空目录中创建以下三个文件。命令 `size` 用普通槽位 `/args` 取得命令行参数，再把第一个参数传给回调 `/measure`。回调路径本身就是槽位，无需再写入 `slots`。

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

### 验证独立运行和回调校验

运行 `global-jr build`，再运行 `node dist/size.mjs hello`，应输出 `5`。只复制 `size.mjs` 到空目录也能运行。

构建时检查回调绑定、单键调用表达式和空对象占位。`ctx.call` 才按[回调契约](../../actions/docs/binding.md#回调参数)检查实参和结果。例如传入空字符串会在 `$count` 的 `schema` 处失败。

## 选择可选回调的交付方式

独立构建默认带齐所选入口引用的实现，缺少可选回调同样会停止构建。要把选择留给消费方，改用[带可选依赖的插件包](package.md#让消费方选择是否安装回调插件)。

在[构建动作](artifacts.md#从源码构建或制包)中用 `bindings` 按目标项目的直接插件别名选择：

- `include` 要求所选入口实际引用并编入该绑定；只安装该依赖不够。`dev: true` 的绑定默认不交付，必需路径引用它时，构建指出别名并提示用 `include` 选入。`dev` 不改变运行时可选性。
- `omit` 用于[声明为可选的包绑定](../../../docs/composition/manifest.md#可选包依赖)。即使构建机已装好该包，也省去其回调实现；使用该回调时报告缺包。若其他必需路径仍引用同一来源（例如通过另一个别名调用或静态导入模块），构建会指出冲突。

## 核对 JR 随版动作

在完整 JR 安装根目录运行以下命令。列表和详情里的 `after` 都应显示 Time 的项目说明，详情还列出动作的输入示例：

```sh
global-jr show --in plugins/time --kind action
global-jr show after --in plugins/time --kind action
```

[随版动作清单](../../README.md#组合随版工具动作)保留提供方和所选动作的说明、示例与扩展字段。
说明和[示例](../../../docs/composition/manifest.md#示例的展示顺序)各自优先用动作声明；扩展数据不增加公开入口。
版本取本次 JR 构建版本，不带作者命令、构建配置、源码绑定或本机部署。只保留仍在交付范围内的默认动作。

提供方声明了[插件设置](../../settings/docs/development.md#选择字段声明)时，随版清单会内联外置 Schema，并在省略 `settings.id` 时写入提供方的包名。
在使用方项目运行 `global-jr settings get <依赖别名> --in .`，可核对生效值。

- Python 和 Rust 客户端、Events、Time 和服务客户端动作使用各自目录中的模块和随包资源。服务清单只交付请求、查询和执行控制动作。
- 声明查询、构建与管理动作共用 `plugins/tool-actions.mjs`。JR 统一准备资料，不运行这些工具的资源生成器。
  请[直接绑定安装目录中的清单](../../distribution/README.md#核对动作来源和项目版本)，不要只复制清单。
