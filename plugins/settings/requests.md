# 用 JR 请求生成默认值

如果值已经确定，直接[填写普通设置](README.md#从模板开始)。需要计算时，把一次 `run` 放在全局层或用户层，让动作返回设置对象。**只使用受信的设置目录和全局项目**：读取值可能在本机执行代码。

## 让图片插件按需读取策略

沿用 [Image Kit 的声明和 Node 示例](README.md#声明插件设置)。使用隔离的用户目录和绝对路径 `JR_HOME`，先在空的 `$JR_HOME/jr.yaml` 中公开一个动作：

```yaml
exports:
  actions:
    defaults: ./policy.mjs
```

在同目录创建 `policy.mjs`：

```js
export default () => ({ quality: 85, format: "webp" });
```

在用户层创建 `~/.config/jr/settings/@demo/image/settings.jr/policy.yaml`：

```yaml
provides: [quality, format]
run:
  $defaults: {}
```

没有其他覆盖时，在 Node 示例中用下面三次读取替换原来的 `resolve()` 调用：

```js
await settings.resolve("quality", { quality: 75 });           // 75，不执行请求
await settings.resolve(["quality", "format"], { quality: 75 }); // 75 和 webp，执行一次
await settings.resolve("quality");                             // 85，复用策略结果
```

每次返回 `{ values, sources }`。第三次的 `sources.quality` 是请求文件路径。要预览可能执行的请求，用 `settings.inspect("quality")` 查看 `requests`，或在示例项目运行 `global-jr settings explain image --project .`。

## 放置和执行规则

- **位置**：把[设置文件路径](README.md#选择设置层和命名配置)末尾的 `.yaml` 换成 `.jr/`，每份请求一个 YAML 文件。例如默认配置用 `settings.jr/`，命名配置用 `profiles/work.jr/`，共用字段用 `.shared.jr/`。当前目录层只读静态设置。
- **请求**：`provides` 必填，列出可能返回的顶层字段，同目录内每个字段只能由一份请求声明。类型和来源限制沿用插件声明。请求使用全局项目的本地动作，支持单个 `run` 和可选的 `defs`，保留 JR 引用与组合语义。动作返回对象，缺省字段可由低优先级来源补齐，额外字段报错。[凭据](providers.md)另由受信入口取得。
- **覆盖**：按原有来源顺序合并，同层普通文件优先于请求。较高层已替换整个值时跳过低层计算；对象仍要合并子字段。跨字段约束可能需要额外读取关联字段。
- **时机**：省略 `load` 或填 `load: first`，同一 Settings 实例复用最先成功的结果，失败可重试。还没有结果时，并发读取各自计算、各自返回。`load: each` 每次需要时执行。一次读取中，同一请求无论命中几个字段都只执行一次；需要不同取值时机就拆成不同请求。
- **嵌套**：动作可以再次读取同一来源，但要有终止条件。读取静态值和复用结果不增加深度；运行设置请求的动作接着当前[动作调用链](../../docs/plugins/binding.md#动作嵌套深度)计层。
