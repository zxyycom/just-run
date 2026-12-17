# 用 jr.yaml 声明项目

只在本地使用时，先选[导出普通函数](../README.md#运行第一个动作)、[保留已有命令](#已有命令)或[引用本地项目](#本地项目)。需要固定版本时，作者[构建和发布](distribution.md)，使用方[安装依赖](installation.md#安装项目)。

## 项目清单

`jr.yaml` 声明工具有哪些入口、依赖谁。本地执行时，`jr` 使用从当前工作目录向上找到的第一份清单。模块、请求文件、Schema 和本地依赖的相对路径都以声明它们的文件为基准。命令行传入的请求文件路径则相对工作目录。文件格式见 [YAML 与 JSON](request-syntax.md#文件格式)。

| 字段 | 何时写 | 值与作用 |
| --- | --- | --- |
| `exports.cli` | 公开命令 | 命令名 → Node 可执行的 JS/TS 入口文件或[组合请求](plugins.md#项目入口)。例如 `greet: ./main.mjs` 供 `jr greet hello` 调用 |
| `exports.actions` | 公开动作 | 动作名 → 模块、模块中的具名函数或组合请求。例如 `sum: ./math.mjs#add` 供 `$sum` 调用。约束写在[动作声明](plugins.md#模块与声明)中 |
| `plugins` | 引入动作或项目 | 别名 → 动作声明、项目清单地址或[按名称引用](installation.md#在本地项目中按名称声明依赖)。引用其他项目时，用 `别名.公开名` 访问其入口 |
| `commands`、`devPlugins` | 提供作者命令 | `commands` 把作者命令名映射到请求文件，执行时还可用 `devPlugins` 声明的开发依赖。两者都不作为公开入口交付 |
| `name`、`version`、`description` | 交付项目 | 项目名、精确版本字符串和用途。源码运行可省略，名称默认取目录名，版本默认 `local` |
| `runtime` | 限定 Just Run 版本 | 可选，要求与运行中的 Just Run 版本精确匹配；与工具自身的 `version` 分开 |
| `limits` | 多次调用争用资源 | 额度名 → 共享上限。动作声明初始占用 `uses`，请求可再限制[本批额度](request-syntax.md#调度) |

### 路径与可见性

在 `plugins` 下，`.yaml` 或 `.yml` 路径指向依赖项目的清单；在 `exports.cli` 或 `exports.actions` 下，它指向要执行的组合请求。

写了 `exports`，其他项目只能看到其中列出的入口；本项目的请求仍可调用 `plugins` 中的动作。省略 `exports` 时，`plugins` 绑定的动作和引入的公开入口会按别名向外提供。多层引用逐层加前缀，例如 `$left.member.mark`。

入口名和别名不能为空、带首尾空白、以 `$` 开头或使用保留名 `ref`、`merge`。`$` 只在[请求](request-syntax.md)里标记调用。同一作用域内同类入口的最终名称不能冲突。给命令起名时避开 `jr --help` 列出的内置命令。

## 已有命令

进入自己的工具目录。假设原来用 `node main.mjs hello`，只需在同级的 `jr.yaml` 声明命令名：

```yaml
exports:
  cli:
    greet: ./main.mjs
```

试跑时，在空目录里创建这份清单，并在同级 `main.mjs` 写 `console.log("Hi " + process.argv[2]);`。运行：

```powershell
jr greet hello
```

这段脚本打印 `Hi hello`。`jr` 用 Node 启动入口并转交后续参数，保留原程序的输入输出和退出码。需要改造命令行时，见[把已有 CLI 换成 CLI 插件](../plugins/cli/README.md)。

### YAML 命令的终端输出

YAML 命令默认将返回值打印为一行 JSON。若要分别写两路输出和退出码，在 `exports.cli` 使用 `{module: ./command.yaml, output: terminal}`。结果必须提供字符串 `stdout`、`stderr` 和 0 到 255 的整数 `exitCode`；文本按原样写入。见[把已有 CLI 换成 CLI 插件](../plugins/cli/README.md#参数与返回值)。

## 本地项目

例如，`author/jr.yaml` 公开动作 `mark` 和命令 `stamp`。在相邻的 `app/jr.yaml` 中给这个项目取别名 `marker`：

```yaml
plugins:
  marker: ../author/jr.yaml
```

在 `app/` 中用 `jr marker.stamp hello` 调用命令，用 `run: {$marker.mark: hello}` 调用动作。[本地源码](../examples/project-versions.md#引用本地源码)可以直接引用。需要固定版本时，改用[发行版依赖](installation.md#在本地项目中按名称声明依赖)。

## 查公开入口

运行 `jr plugin list` 列出当前项目的公开入口和本机命令。`kind` 为 `action` 表示动作，`cli` 表示命令。与本机命令同名时，优先列出项目命令。项目内的私有动作可供本项目请求使用，公开范围见[路径与可见性](#路径与可见性)。

用 `jr plugin info <名称>` 查看列表中某个入口的项目、版本、用途和示例，例如 `jr plugin info marker.mark`。安装后可离线查询，查询不加载目标模块。[显式选版](installation.md#安装与选版)时只查当前项目。`jr list` 用于[查托管批次](hosting.md#根据回执继续)。

作者可把入口路径展开成带 `module` 的对象，附上 `description`、`example` 或 `help`。入口未写 `description`、`example` 时，沿用项目同名字段。示例中的 `{name}` 会替换成调用方看到的全名，例如 `jr {name} hello` 通过别名显示为 `jr marker.stamp hello`。

缺少示例时，`jr` 为命令补上 `--help`、为动作补上字符串 `hello`，仅展示调用形式。实际输入要求见作者的 `help`、[`schema` 与 `callbacks`](plugins.md#模块与声明)。

## 直接绑定模块

只想临时试模块时，给本地 `preview` 或 `run` 传 `--config`，用指定配置替代项目查找。本地配置只含非空的 `plugins` 模块映射和可选的 `limits`，与项目选版参数 `--version` 互斥。`submit --config` 指定的是[服务配置](hosting.md#准备与连接)。

在 Just Run 仓库根目录用[本地配置](../examples/local.yaml)试跑：

```powershell
jr preview --config examples/local.yaml count hello
jr run --config examples/local.yaml count hello
```

预览显示 `count` 和 `hello`，运行返回 `[{"id":"default","result":5}]`。
