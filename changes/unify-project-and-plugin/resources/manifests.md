# 清单与两版发行样例

从 [1.1](../tasks.md#implementation) 开始，用下列文件确定输入和可观察结果。这里定义实现目标；现有程序能读取 YAML，项目安装和选版由后续任务实现。

## 作者清单

`author/jr.yaml` 导出一个带版本标记的动作。路径相对声明文件，示例中的版本号属于合成插件。

```yaml
name: stamp
version: 1.0.0
description: 给输入标记实现版本
exports:
  actions:
    mark: ./mark.mjs
```

`author/mark.mjs` 只有一行：`export default value => ({v: 1, value});`。使用 UTF-8、无 BOM、末尾一个 LF。构建第二版时把清单版本改为 `2.0.0`，源码中的 `v: 1` 改为 `v: 2`。

- 只消费依赖的项目仅需 `plugins`。作为可发行单元时提供名称、精确版本与用途；只聚合运行依赖的清单可作为套装。
- `exports.actions` 将动作名映射到模块、单根请求或适配声明；`exports.cli` 将命令名映射到 CLI 组合请求。两者按需提供。
- `commands` 将作者命令名映射到请求文件，`build` 与 `publish` 复用这条路径。`devPlugins` 与 `plugins` 同形，只在作者侧解析。可选的 `runtime` 指定所需的 Just Run 版本。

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
3. 用套装 `left` 和 `right` 分别导出同名的 `mark`，核对 `left.mark` 和 `right.mark` 可并存。将两个本地名都写成 `left`，应报重复键并定位使用方清单；让套装相互引用，应显示完整环路。
