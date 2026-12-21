# Design

把识别参数和消费参数分开。命令实现决定路径、格式、校验和合并，命令树不隐式访问外部输入。

## Context

原先的整份输入路径会用同名选项覆盖文档字段；输入字段还负责路径转换、读流和暂存。仓内四个媒体清单共 15 个命令只用到整份文档与 `baseDir`。JR 的 run、preview、batch submit 已经显式解析请求。

## Goals / Non-Goals

保留短命令和组合 DSL 的分工。调用上下文仅供本地命令直接执行时使用，与业务 JSON、声明输出和托管协议分开。此次安装范围为工作区四个媒体插件的直接依赖。

## Decisions

### Intended Change

- 只接受直接参数与 argv 转发。旧配置在命令节点上报迁移错误，仍允许显式子命令表使用同名命令词。
- 本地直接命令目标通过 `ctx.cli` 获取调用目录、匹配命令、可得的使用方与声明目录和按需打开的 stdin。命令实现选择是否读取。独立制品不携带构建机路径。
- 按[声明与调用分工](../../docs/records/decisions/261217-separate-declaration-expansion-from-calls.md)，文件内容不进入 JR 调用展开。JR 请求入口保留自己的读取器。

### Resulting Impacts

去掉命令树的文件模式、读取器注入和描述字段。媒体插件用命名动作接收路径，随包适配器读取请求，拒绝嵌套 `request`。文档中的业务值直接交给所选的 Python 进程，跳过 JR 槽位求值。绘图回执由 Plot Kit 提取 `resolved`。

## Risks / Trade-offs

仓外旧清单需删除旧字段，让命令入口先解析路径再交给原来的业务函数。媒体命令按每次一份、最多 1 MiB 读取，按需加载 `yaml`。四个独立项目各自声明依赖，随包适配器与[维护源](../../plugins/native-process/python.mjs)的一致性由[进程复验](../../workflows/native-media.ts)检查。

## Open Questions

无。
