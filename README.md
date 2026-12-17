# Just Run

用 Just Run（`jr`）把工具里的函数和命令放进同一份 [`jr.yaml`](docs/projects.md#项目清单)。**命令**接收命令行参数，**动作**接收数据、返回结果。两种入口可以共用业务代码。

[安装 jr](docs/installation.md#运行-jr) · [浏览插件与项目](plugins/README.md) · [运行第一个动作](#运行第一个动作) · [接入自己的项目](#接入自己的项目) · [查看示例](examples/README.md)

## Just Run 提供什么

| 目标 | 从这里开始 |
| --- | --- |
| 找工具、查用法 | [内置能力](plugins/README.md#内置能力) · [浏览可选项目](plugins/README.md#可选项目) · [查询公开命令与动作](docs/projects.md#查公开入口) |
| 安装和更新 | [安装项目或依赖](docs/installation.md#安装项目) · [配置项目源](docs/installation.md#默认目录与自定义源) · [更新与选版](docs/installation.md#安装与选版) |
| 组合和批量执行 | [组合动作](docs/plugins.md#项目入口) · [批量请求](docs/request-syntax.md#逐项指定动作) |
| 调度和恢复 | [本批额度与优先级](docs/request-syntax.md#调度) · [托管、查单与恢复](docs/hosting.md) |

## 运行第一个动作

确认 `jr --help` 能显示帮助后，在空目录里创建三个文件。先把普通函数写入 `math.mjs`：

```js
export function add({a, b}) {
  return a + b;
}
```

在 `jr.yaml` 里把函数导出为动作 `sum`：

```yaml
exports:
  actions:
    sum: ./math.mjs#add
```

在 `sum.yaml` 里写这次要传的参数：

```yaml
run: {$sum: {a: 7, b: 2}}
```

在这个目录里运行以下命令。预览也会加载模块，请只使用受信的项目。

```sh
jr preview sum.yaml
jr run sum.yaml
```

预览显示动作 `sum` 和输入 `{"a":7,"b":2}`。运行返回 `[{"id":"default","result":9}]`。下次只改请求，就能[一次计算多组输入](docs/request-syntax.md#同一动作的多组输入)。

## 接入自己的项目

| 我想做什么 | 做法 |
| --- | --- |
| 沿用 Node 脚本的参数和输出 | [把原脚本声明为命令](docs/projects.md#已有命令)，继续由原程序读取参数 |
| 让命令和动作共用函数 | [用 CLI 插件声明参数、帮助和终端输出](plugins/cli/README.md) |
| 把函数交给其他项目使用 | [导出为动作](#运行第一个动作)，由使用方[按别名引用](docs/projects.md#本地项目) |
| 在请求中调用非 JS 工具 | [接入输出 JSON 的原生命令](docs/plugins.md#原生命令) |
| 交付工具 | [构建与发布项目](docs/distribution.md) · [打包成独立入口](docs/distribution.md#把固定组合打包成独立入口) |

## 工作原理与规范

[一次调用如何执行](docs/how-it-works.md) · [`jr.yaml` 项目规范](docs/projects.md#项目清单) · [请求 DSL](docs/request-syntax.md) · [插件开发规范](docs/plugins.md) · [托管调度器](docs/hosting.md)

[开发与验证](docs/development.md) · [候选决策与调查](docs/records.md)
