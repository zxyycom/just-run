# Design

由语言插件按需提供脚本绑定，使用方仍能核对来源与权限。

## Context

JR 已有[插件动作和回调](../../plugins/actions/docs/binding.md)。下例展示目标体验，假定 Python 环境已经注册 `Path`，动作返回路径列表。

```python
return [Path(p).name for p in jr.git.changed() if p.endswith(".md")]
```

## Goals / Non-Goals

让常用库和已有动作可以复用，缩短每次提交和审核的脚本。这里只处理临时脚本可见的名称、按需导入与审核，不要求普通应用运行在 Agent 环境中。

## Decisions

### Intended Change

将 `jr.<项目别名>.<动作名>` 作为脚本便利写法，如 `jr.git.changed()`；语言库沿用 `Path` 等原生名称。由可选语言插件按需提供绑定。动作名称和类型提示来自公开描述；同进程 JS/TS 优先复用 `embed-jr-runtime` 的调用约定，跨进程复用 `call-jr-from-other-languages` 的服务契约。脚本预注册不另建选版、执行或授权机制。

### Resulting Impacts

用同一项任务对照普通脚本与预注册环境，核对输出、调用文本长度和审核者可见的动作来源、参数及临时代码。预注册沿用当前项目的选版和调用权限。

## Risks / Trade-offs

隐式导入缩短了脚本，也可能隐藏名称来源。需要能从当前项目查明绑定，并让审核者看到临时代码本身。

## Open Questions

哪些重复导入值得默认提供？先从实际短脚本核对调用频率和审核成本，再决定预注册集合。
