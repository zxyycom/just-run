# 项目清单与发行样例

本地解析使用 `author`、`A`、`B` 和 `math` 四个相邻目录。按发行源安装时增加同级的 `feed` 目录。路径均相对其声明文件。

## 入口与依赖

| 字段 | 由谁使用 |
| --- | --- |
| `name`、`version`、`description` | 发布项目提供名称、精确版本与用途。只引用依赖的项目可以仅写 `plugins` |
| `plugins` | 项目内用别名引用模块或项目。模块路径取默认函数，`路径#导出名` 取具名函数。项目别名限定其公开导出 |
| `devPlugins`、`commands` | 作者命令将命令名映射到请求文件，可额外使用与 `plugins` 同形的开发依赖 |
| `exports.actions`、`exports.cli` | 动作名指向函数、单根请求或原生适配声明；命令名指向 CLI 组合请求。按需提供 |
| `runtime` | 可选的 Just Run 版本要求。独立制品按自身运行条件启动 |

官方根清单片段展示 `commands.build` 与 `exports.cli.jr` 的分工，路径仅用于演示绑定关系。

```yaml
plugins:
  cli: ./plugins/cli.mjs
  yaml: ./plugins/yaml.mjs
  install: ./plugins/manage.mjs#install
  update: ./plugins/manage.mjs#update
devPlugins:
  pack: ./scripts/pack.mjs
commands:
  build: ./requests/build.yaml
  publish: ./requests/publish.yaml
exports:
  cli:
    jr: ./requests/jr.yaml
```

## 同一项目的多个导出

`math/jr.yaml` 把两个普通函数导出为动作。组合请求也可复用它们。

```yaml
name: math
version: 1.0.0
description: 计算两数的和与差
exports:
  actions:
    add: ./math.mjs#add
    subtract: ./math.mjs#subtract
```

`math/math.mjs` 无需 SDK：

```js
export const add = ({ a, b }) => a + b;
export const subtract = ({ a, b }) => a - b;
```

使用方声明 `plugins: {calc: ../math/jr.yaml}`，调用 `$calc.add` 和 `$calc.subtract`。一次安装选择一个 `math` 版本，两个动作共同引用该版本的制品。

## 回调参数

构建插件从 `.ts` 或 `.d.ts` 的指定导出提取签名与注释。下面的 `GenerateInput` 描述调用契约。运行时传给插件的是可保存的表达式。

```ts
export interface GenerateInput {
  image: string
  /** 上传素材并返回可读取的地址。 */
  upload: (source: string) => Promise<string>
}
```

请求写 `upload: {$store.upload: {}}`。插件通过 `await ctx.call(input.upload, input.image)` 把素材交给调用方选定的动作。

| 阶段 | 处理规则 |
| --- | --- |
| 构建 | 将 `/upload` 标为调用时传参的槽位，保留实参和解包后结果的 Schema，生成离线帮助。转换失败要指出导出与字段，也可直接提供 Schema 和槽位说明 |
| 预检 | 这种槽位检查表达式、目标绑定与空占位。普通嵌套调用仍检查目标的原始输入 |
| 调用 | 实参须满足调用方的参数要求和目标的输入要求。未调用时不执行目标 |
| 返回 | 先校验目标结果，再按调用方要求检查返回值。共享结果也按本次调用要求校验。失败时指出槽位和阶段 |

## 作者清单

`author/jr.yaml` 用于区分 `stamp` 的两个版本。

```yaml
name: stamp
version: 1.0.0
description: 给输入标记实现版本
exports:
  actions:
    mark: ./mark.mjs
```

`author/mark.mjs` 只有一行：`export default value => ({v: 1, value});`。使用 UTF-8、无 BOM、末尾一个 LF。构建第二版时把清单版本改为 `2.0.0`，源码中的 `v: 1` 改为 `v: 2`。

## 发行描述

本地发行源以 `feed/jr.yaml` 作为更新入口。示例每版只有一个跨平台模块；构建时把源码原样放入对应版本目录。

```yaml
name: stamp
version: 1.0.0
description: 给输入标记实现版本
exports:
  actions:
    mark: mark.mjs
artifacts:
  default:
    mark.mjs:
      url: ./1.0.0/mark.mjs
      sha256: 863a07fe005089a03cecb08a28a8b5691192eec57334b41efa9429c9fbc30232
```

第二版保留原制品，更新版本号，替换 `artifacts.default` 下的条目：

```yaml
name: stamp
version: 2.0.0
description: 给输入标记实现版本
exports:
  actions:
    mark: mark.mjs
artifacts:
  default:
    mark.mjs:
      url: ./2.0.0/mark.mjs
      sha256: d11cf6ce8d1a7c9ad713621954825213ce5c973780942e9c234807476407171a
```

原生制品用具体平台键（如 `win32-x64`），优先匹配当前平台，缺项时只可使用显式提供的 `default`。

## 两个使用项目

把以下清单分别保存为 `A/jr.yaml` 和 `B/jr.yaml`，各自维护 `jr.lock`。直接引用作者项目时把来源改为 `../author/jr.yaml`。

```yaml
plugins:
  marker: ../feed/jr.yaml
```

两个目录都使用内容为 `run: {$marker.mark: hello}` 的 `request.yaml`。本地解析与更新步骤见[验收场景](acceptance.md)。
