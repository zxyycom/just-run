# Design

用一个 Python 片段说明预期体验，具体实现留到独立讨论时决定。

## Context

JR 已有[插件动作和回调](../../docs/plugins.md)。以下是希望在临时 Python 函数体中写出的代码，示例假定环境已注册 `Path`，且示例动作返回路径列表。

```python
return [Path(p).name for p in jr.git.changed() if p.endswith(".md")]
```

## Goals / Non-Goals

让常用库和已有动作可以复用，缩短每次提交和审核的脚本。当前 JR 项目组合、命令分派和版本管理可以独立推进。

## Decisions

### Intended Change

JR 动作统一写作 `jr.<项目别名>.<动作名>`，如 `jr.git.changed()`；语言库沿用 `Path` 等原生名称。暂定由可选的语言插件提供这些绑定，按需加载。

### Resulting Impacts

后续用同一项任务对照普通脚本与预注册环境，核对输出、调用文本长度和审核者可见的动作来源、参数及临时代码。预注册沿用当前项目的选版和调用权限。

## Risks / Trade-offs

隐式导入缩短了脚本，也可能隐藏名称来源。需要能从当前项目查明绑定，并让审核者看到临时代码本身。

## Open Questions

首个真实任务最常重复哪些导入？脚本应如何查询可用绑定、传递动作参数和接收错误？
