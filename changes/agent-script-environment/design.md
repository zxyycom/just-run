# Design

拟由语言插件为短脚本预注册常用库和项目动作，让审核者仍能核对调用目标和参数。

## Context

下例是期望的 Python 函数体，不是现有客户端的写法。假设环境已注册 `Path`，项目的[直接依赖](../../docs/composition/exports.md#从另一份清单调用动作) `git` 公开了接收 `{}`、返回路径列表的 `changed` 动作。

```python
return [Path(p).name for p in jr.git.changed() if p.endswith(".md")]
```

现有调用方式取决于执行环境：

- 在 Node 中用 [Runtime 的 `openActions`](../../plugins/runtime/README.md#按声明调用动作) 打开项目后，按项目中的动作名调用。上例对应 `await jr.call("git.changed", {})`。
- [Python 和 Rust 客户端](../../plugins/service/docs/clients/python-rust.md#选择方法与处理错误)向已运行的受信本机服务提交单个动作。`call(id, action, value)` 用服务端开放的动作名，不能假定它与项目中的 `git.changed` 相同。

## Goals / Non-Goals

让常用库和已有动作可以复用，缩短每次提交和审核的脚本。这里只处理临时脚本可见的名称、按需导入与审核，不要求普通应用运行在 Agent 环境中。

## Decisions

### Intended Change

拟由可选语言插件按需提供绑定。语言库沿用 `Path` 等原生名称，依赖的动作写作 `jr.<项目别名>.<动作名>`。
从[动作详情](../../plugins/manager/docs/query.md#读取查询结果)核对名称，按已声明的输入和结果契约提供类型提示。跨进程调用沿用服务的[提交和回执约定](../../plugins/service/docs/clients/protocol.md#提交与查询)。

### Resulting Impacts

预注册不另建选版、执行或授权机制。用同一项任务对照普通脚本与预注册环境，核对输出、调用文本长度和审核者可见的动作来源、参数及临时代码。

## Risks / Trade-offs

隐式导入缩短了脚本，也可能隐藏名称来源。需要能从当前项目查明绑定，并让审核者看到临时代码本身。

## Open Questions

哪些重复导入值得默认提供？先从实际短脚本核对调用频率和审核成本，再决定预注册集合。
