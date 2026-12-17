# 浏览插件与项目

[浏览随仓项目](#可选项目) · [安装工具或依赖](../docs/installation.md#安装项目) · [配置其他来源](../docs/installation.md#默认目录与自定义源) · [开发自己的插件](../docs/plugins.md)

## 内置能力

这些能力随 `jr` 提供，通过命令或声明使用。`jr --help` 列出内置命令，[`jr plugin list`](../docs/projects.md#查公开入口) 列出当前项目的公开入口和本机命令。

| 要做什么 | 如何使用 |
| --- | --- |
| 读取 YAML 或 JSON | 项目、配置和请求按[文件格式](../docs/request-syntax.md#文件格式)解析 |
| 在组合请求里读输入 | 用局部动作 [`$input`](../docs/plugins.md#项目入口) 读取命令参数或调用者传入的值 |
| 根据 TypeScript 声明生成帮助和校验规则 | 构建时读取动作的 [`declaration`](../docs/plugins.md#从声明生成帮助和校验规则) |
| 构建与发布 | [`jr build` 和 `jr publish`](../docs/distribution.md) 默认调用构建插件 |
| 管理依赖和命令 | 用 [`jr install`、`jr update`、`jr link`](../docs/installation.md#安装项目) 管理项目和本机命令 |

## 可选项目

每个项目用自己的 `jr.yaml` 声明公开入口。按用途选一个项目，再按项目说明试跑或安装。

| 需求 | 项目与入口 | 使用说明 |
| --- | --- | --- |
| 让函数支持命令行参数、帮助和终端输出 | [CLI](cli/jr.yaml) 的 `command` 动作 | [把已有 CLI 换成 YAML 入口](cli/README.md) |
| 通过渠道生成图片或视频 | [Generate](generate/jr.yaml) 的 `generate` 命令和动作 | [离线试跑与安装](generate/README.md#从源码试跑) · [渠道实现](generate/README.md#渠道实现约定) · [托管生成](generate/README.md#托管生成) |

## 在自己的项目中使用

例如，要试用 CLI 插件，在 `just-run/` 旁新建一个空目录，写入 `jr.yaml`：

```yaml
plugins:
  cli: ../just-run/plugins/cli/jr.yaml
```

在新目录运行 `jr plugin info cli.command`，可以看到动作的用途和示例。这里省略了 `exports`，所以 `cli.command` 对外可见。若项目已声明 `exports`，请求仍可调用 `$cli.command`，但它是[项目私有动作](../docs/projects.md#路径与可见性)。

需要固定版本时，在使用方[声明发行版依赖](../docs/installation.md#在本地项目中按名称声明依赖)。只需从任意目录运行命令时，[安装到本机](../docs/installation.md#安装项目)。
