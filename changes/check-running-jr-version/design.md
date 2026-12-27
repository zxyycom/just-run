# Design

同一次启动只认一个实际宿主；读取要求时不替所有潜在调用作兼容判断。

## Context

[宿主调查](../../docs/records/issue-drafts/261227-identify-jr-host.md)区分了固定版本常量和递归读锁两个错误。
[构建入口](../../plugins/build/descriptions.ts)已写入有效版本，独立文件不必依赖旁边的 build.json。

## Goals / Non-Goals

修正已有精确要求，复用现有入口上下文。项目自动选版和全局回退可另行交付，不改变共享服务选宿主的规则。

## Decisions

### Intended Change

源码入口从宿主清单取值，独立 JR 从其根描述取值；区分描述中的发布方与所挂载的插件。自检保留已有 Node 字段并报告 JR 发行版本。
读声明和锁时检查格式、身份与来源；依据[按需解析](../../docs/records/decisions/261218-resolve-only-required-bindings.md)在加载前核对使用方及选中依赖，包括挂载和转导。

### Resulting Impacts

普通 Node 函数无新增前提。有精确要求但实际身份不可确认时允许只读排障，不能猜测版本后执行。
全量查询覆盖的冲突应可定位。已有 `runtime: 0.1.0` 仍表示精确要求；作者先在目标版复验，再显式调整声明和必要的发行版本。

## Risks / Trade-offs

只读诊断成功不代表能执行。把校验后移过头会让不兼容模块先产生副作用；把宿主身份设为可变全局值会混淆多个调用环境。

## Open Questions

实施前核实直接调用与服务入口如何传递已有上下文，以及旧单文件缺少根描述时的诊断。若必须破坏已有公开签名，先另行评审。
