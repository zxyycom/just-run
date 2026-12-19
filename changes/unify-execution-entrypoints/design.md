# Design

将入口解析与项目执行分开，环境在调用边界确定一次。

## Context

隔离样例中，`limits: {cpu: 1}` 下的 `jr sample echo ok`（直绑 `$copy`）和 `jr sample fixed`（YAML 组合）一旦声明 `uses`，都报“声明 uses 需要调度器”。同样的请求通过运行命令和 Runtime 已能区分可执行与超限。以[执行环境选择](../../docs/records/decisions/261218-select-execution-by-environment.md)为准。对照 [项目入口](../../src/project.ts)、[本地执行插件](../../plugins/just-run/local/index.ts) 和 [Runtime 项目接口](../../packages/runtime/project.ts)。

## Goals / Non-Goals

统一环境选择、准入和嵌套调用上下文。多个项目已能[向同一服务提交动作](../../docs/hosting.md)，本项让独立命令按部署复用这条路径。外部进程自行执行业务、只向调度器申请额度是独立的后续能力。

## Decisions

### Intended Change

1. **解析命令和动作。** 各自按来源、依赖和锁定版本解析。使用共享宿主不改变项目的动作来源；服务只执行部署已开放且与请求匹配的动作。
2. **执行前选定环境。** 遵守显式目标和部署约束。普通动作、进程内占用与本地生命周期按需装配。需要跨进程共享资源或实例、或要求托管时，按部署连接全局默认宿主或指定实例。仅声明 `uses` 不足以决定走服务。
3. **复用执行入口。** 本地调用统一准入；托管调用沿用 [Runtime 服务接口](../../packages/runtime/README.md) 的 `call` 或 `submit`。等待方式独立于执行位置。选定服务后不因故障改成本地执行。
4. **沿用上下文。** 嵌套调用继承资源归属、只读约束和取消信号。调用结束只释放本方创建的环境或借用，共享宿主按 `idle-global-jr-service` 的策略管理。

### Resulting Impacts

消费项目可通过公开接口启动，复用已有的环境与调用语义。[Runtime 文档](../../packages/runtime/README.md) 和命令帮助需给出同一个跨目录样例。

## Risks / Trade-offs

复用范围过大可能串用项目配置。用两个存在同名动作且锁定不同版本的项目交错调用，核对选择结果和释放顺序。

### 验收证据

`entrypoints.ts`、`entrypoints-service.ts`、`fixed-admission.ts` 覆盖 CPU 上限 1 时省略、1、2 三种需求，跨项目选源、嵌套取消、未开放动作、原号续查与固定组合。源码及单文件均通过。`entrypoints-cost.ts` 测得首次装配和解析各一次，无额度时不创建调度器；后续 100 次调用无新增环境、解析或调度器。

## Open Questions

已确认：沿用 `openProject()` 和显式部署。固定组合支持本地额度；遇到托管绑定时提示使用项目入口。现有接口足以承载独立调用。
