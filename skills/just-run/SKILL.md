---
name: just-run
description: 首次使用 Just Run（jr）、在有 jr.yaml 的项目中查找或调用工具、组合动作做批处理，或准备写临时插件时使用。
---

# 用 Just Run 复用工具

先查现有工具，能直接调用就不写插件。**命令**接收终端参数，**动作**接收结构化输入并返回结果。两者可以共用一个 JS/TS 函数。

## 首次使用

用 `node -v` 确认 Node.js 24.18+，再查 `jr` 和 `global-jr` 的位置和来源（PowerShell：`Get-Command jr, global-jr`）。只想试跑时，直接用下方的空目录示例。

没有命令链接时，用 `node <绝对路径>/just-run.min.mjs`，或在源码依赖齐备时用 `node <源码根目录>/src/cli.ts`。两者默认等同于 `jr`；调用 `global-jr` 时设 `JR_INVOKED_AS=global-jr`，用完恢复原值。没有受信入口时说明缺什么，不自行安装。

## 先查项目，再查全局

`jr` 从工作目录向上找最近的 `jr.yaml`，只有找不到项目才用全局环境。项目缺某个命令时不会自动转查全局。`global-jr` 始终调用全局命令。没有项目时直接查全局。

1. **看清单**：`global-jr project inspect` 展开最近的本地清单，不加载目标模块。先核对项目、依赖和代码来源；清单可读不代表工具可运行。
2. **查项目入口**：在项目根运行 `global-jr plugin list --project .`，再用 `global-jr plugin info <入口名> --project .` 看用法和输入输出约束。`--project .` 只查当前目录，在子目录用 `--project <项目根目录>`。
3. **查全局入口**：`global-jr --help` 看管理命令，`global-jr plugin list` 和 `global-jr plugin info <入口名>` 查全局工具。按 `kind`（`cli` 或 `action`）和 `project` 区分同名项。全局启用不等于项目能调用该动作。

## 调用已有工具

- **命令**：受信项目指定了 `defaultCli`（如 `defaultCli: tools`）时，用 `jr --help` 看默认命令树，直接运行 `jr <子命令>`。未声明时用 `jr <导出名> --help`，即使导出名为 `jr` 也写 `jr jr --help`。独立脚本自行解释参数，包括 `--help`。全局命令用 `global-jr <命令名>`。
- **动作**：**预览也会加载模块，先确认项目或配置受信。** 按契约写请求，用 `global-jr preview <请求文件>` 核对每项的动作、输入和来源，再按授权用 `global-jr run <请求文件>` 执行同一请求。两者默认从工作目录向上找项目；无项目时，在请求文件前加 `--config <本地配置>`。

安装、修改环境、对外发送数据或付费前先确认授权。缺依赖时核对 `jr.yaml` 和 `jr.lock`。获准后在项目根用 `global-jr install --project .` 恢复；带目标的 `install` 只取件。获准新增依赖才用 `global-jr use <目标> --project .`，会写声明和锁。这两条全局管理命令省略 `--project` 时操作的是全局环境。

## 在空目录试一个临时插件

首次练习或现有工具不够用时，新开终端会话，进入新建的空临时目录。在此目录保存以下三个文件，无需安装插件。

`text.mjs`：一个普通的具名导出函数。

```js
export function count({ text }) {
  return text.length;
}
```

`jr.yaml`：把函数注册为动作 `count`，让命令 `size` 把位置参数包装成 `{ text }` 交给它。

```yaml
exports:
  actions:
    count: ./text.mjs#count
  cli:
    size <text>: $count
```

`check.yaml`：直接调用同一动作，等价于 `count({ text: "Just Run" })`。

```yaml
run: {$count: {text: "Just Run"}}
```

在 PowerShell 中先执行 `$env:JR_HOME = Join-Path $PWD '.jr-home'`，再选前两列之一逐行执行，预览符合预期再运行。只有单文件时，先把 `$file` 设为它的绝对路径，如 `$file = 'D:\tools\just-run.min.mjs'`。

| 有命令链接 | 只有单文件（PowerShell，按行执行） | 预期结果 |
| --- | --- | --- |
| `global-jr plugin list --project .` | `$env:JR_INVOKED_AS = 'global-jr'; node $file plugin list --project .` | 命令 `size` 和动作 `count` |
| `global-jr preview check.yaml` | `node $file preview check.yaml` | `action` 为 `count`，`input.text` 为 `Just Run`，来源为 `/run/$count/text` |
| `global-jr run check.yaml` | `node $file run check.yaml` | `[{"id":"default","result":8}]` |
| `jr size "Just Run"` | `$env:JR_INVOKED_AS = 'jr'; node $file size "Just Run"` | `8` |

在 Bash 中使用单文件时，把 `file` 设为其绝对路径，在示例目录逐行执行，按上表核对结果：

```sh
export JR_HOME="$PWD/.jr-home"
JR_INVOKED_AS=global-jr node "$file" plugin list --project .
JR_INVOKED_AS=global-jr node "$file" preview check.yaml
JR_INVOKED_AS=global-jr node "$file" run check.yaml
JR_INVOKED_AS=jr node "$file" size "Just Run"
```

试完关闭临时会话。交付时说明实际入口、结果和未验证项。
