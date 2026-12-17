---
name: just-run
description: 用 Just Run（jr）查找和调用已有插件，或在现有工具不够用时，把 JS/TS 函数写成可调用的临时插件。
---

# 用 JR 调用和编写插件

能用现有命令完成就直接调用。需要结构化输入或组合多个步骤时用动作。缺少合适的实现，再写临时插件。

## 调用已有插件

已知入口就跳到对应的调用方式。找工具时，在项目根运行 `global-jr plugin list --project .`，用 `global-jr plugin info <名称> --project .` 查看输入、返回值和示例。找全局命令用 `global-jr plugin list`。

- **命令（cli）**：用 `jr --help` 确认项目提供的命令路径。例如 `jr size --help` 查看参数，`jr size "Just Run"` 输出 `8`。调用全局命令用 `global-jr <命令> …`。
- **动作（action）**：按动作的输入格式传值。只接收字符串的动作可以直接用 `global-jr preview <动作名> "文本"`，再用 `global-jr run <动作名> "文本"`。对象输入写成请求文件，例如 `count.yaml`：

```yaml
run: {$count: {text: "Just Run"}}
```

预览会加载模块，只对受信项目操作。运行 `global-jr preview count.yaml` 核对动作和输入，确认授权后用 `global-jr run count.yaml`。从结果中取 `result`，例如 `[{"id":"default","result":8}]`。

## 写一个临时插件

上面的 `size` 和 `count` 可以共用一个函数。在新的空目录里建两个文件即可试用，无需安装。

**1. 写函数**，保存为 `text.mjs`。参数对应动作的输入，直接返回结果。

```js
export function count({ text }) {
  return text.length;
}
```

**2. 声明入口**，保存为 `jr.yaml`。`#count` 指向具名导出；`$count` 调用这个动作，`<text>` 提供同名字段。只需要动作时省略 `cli` 部分。

```yaml
exports:
  actions:
    count: ./text.mjs#count
  cli:
    size <text>: $count
```

**3. 试用**：在此目录运行 `jr size "Just Run"`，应输出 `8`。要验证动作，把上面的 `count.yaml` 放在同一目录，预览并运行，核对两种调用的结果一致。

入口异常时用 `global-jr check` 自检。安装、单文件运行、命令作用域和开发规范见 [Just Run README](https://github.com/zxyycom/just-run#readme)。
