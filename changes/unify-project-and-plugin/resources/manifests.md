# 清单与两版发行样例

从 [1.1](../tasks.md#implementation) 开始，用下列文件确定输入和可观察结果。这里定义实现目标；现有程序能读取 YAML，项目安装和选版由后续任务实现。

## 入口与依赖

下面是官方项目根 `jr.yaml` 的字段示意，路径用于说明职责。`exports.cli.jr` 是交给使用者的命令，`commands` 是作者在本项目执行的请求。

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

- `plugins` 用本地名绑定模块或依赖项目。模块路径绑定默认函数，`路径#导出名` 选择具名函数；指向项目清单或发行描述时，本地名限定该项目的导出。`devPlugins` 同形，仅供作者命令使用。
- `exports.actions` 将动作名映射到函数、单根请求或适配声明；`exports.cli` 将命令名映射到 CLI 组合请求。两者按需提供。只聚合项目依赖的套装按依赖名转出成员。
- 只消费依赖时可以仅写 `plugins`。发布项目须提供名称、精确版本和用途。可选的 `runtime` 约束调用所需的 Just Run 版本；独立制品按自身运行条件启动。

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

以下是作者提供的契约示例，可放在 `.ts` 或 `.d.ts` 中。构建插件读取指定的导出，供校验和单项帮助共用。

```ts
export interface GenerateInput {
  image: string
  /** 上传素材并返回可读取的地址。 */
  upload: (source: string) => Promise<string>
}
```

这个签名说明 `/upload` 接收的动作如何调用。请求用 `upload: {$store.upload: {}}` 选择调用方可见的动作。插件收到的是表达式，通过 `await ctx.call(input.upload, input.image)` 传入实际素材。

- **构建**：把 `/upload` 标为调用时传参的槽位，分别保留实参和解包后的结果 Schema。直接提供 JSON Schema 时可声明相同的槽位信息。声明转换遇到无法表达的类型时，定位到导出和字段，允许作者改用显式 Schema。
- **预检**：仅对这类槽位检查表达式形状、目标绑定和空占位。普通调用仍预检原始输入。`{}` 只作此处的占位，无需给上传动作的字符串类型增加例外。
- **调用**：把实参交给回调前，检查消费方的参数要求和目标动作的输入要求。返回时先检查目标结果，再检查消费方需要的值，共享命中也要检查。报错指向槽位和失败阶段。未访问的槽位保持惰性。

## 作者清单

`author/jr.yaml` 导出一个带版本标记的动作。路径相对声明文件，示例中的版本号属于项目 `stamp`。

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

`A/jr.yaml` 与 `B/jr.yaml` 起初引用同一发行源。两个项目分别生成自己的 `jr.lock`。

```yaml
plugins:
  marker: ../feed/jr.yaml
```

1. 两边先装第一版。以 `run: {$marker.mark: hello}` 调用，业务结果均为 `{"v":1,"value":"hello"}`。
2. 发布第二版后只更新 B。清空隔离副本中 A 的制品缓存，按原锁重装。A 仍返回 `v: 1`，B 返回 `v: 2`。原锁必须能定位旧文件，不能只保存更新入口。
3. 用 `left` 和 `right` 两个别名引用同一作者项目，核对 `left.mark` 和 `right.mark` 可并存。将两个本地名都写成 `left`，应报重复键并定位使用方清单；让套装相互引用，应显示完整环路。
