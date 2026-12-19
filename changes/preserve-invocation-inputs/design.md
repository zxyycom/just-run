# Design

输入的含义由调用端和字段声明确定，传输方式由部署能力决定。

## Context

[文件输入解析](../../plugins/cli/file-input.ts)、[服务输入](../../docs/hosting.md)及[输入交接约定](../../docs/records/decisions/261218-separate-submission-from-input-transfer.md)和媒体工具分别处理路径、标准流与素材目录。路径字符串在不同进程中未必指向同一对象。

## Goals / Non-Goals

只处理声明为文件、目录、标准输入或数据引用的字段。普通字符串按原值传递。业务所需的文件锁定、快照与共享内存实现归各自提供方。

## Decisions

### Intended Change

1. 先收集请求和 CLI 选项对 stdin 的需求，一个流只能被消费一次。调用端捕获内容并保留文本或字节类型。
2. 请求内相对路径默认以文件所在目录为基准，stdin 与直接命令参数使用调用时工作目录。显式 `baseDir` 覆盖其作用域；服务素材根只解析明确的服务侧路径。
3. 按 `--inputs` 允许的范围传递附件，优先复用可访问的数据引用。不能共享路径时才走显式内容交接，不遍历或复制整个目录。
4. 本地执行时保留本地输入。托管时核对引用的有效期覆盖排队、执行和消费，释放责任跟随引用所有者。

### Resulting Impacts

CLI、服务客户端和数据插件分别负责解释、交接和生命周期。[Image Kit](../../plugins/image-kit/main.py) 与 [Pick Board](../../plugins/pick-board/actions.mjs) 提供跨语言和路径验收样例。

## Risks / Trade-offs

提前读取会增加内存占用。分别统计请求体字节、附件复制次数和峰值内存；传输未完成时阻止宿主闲退。

### 验收证据

`inputs-invocation.ts`、`inputs.ts`、`media-stdin.ts` 和真实 CLI 覆盖跨目录同名文件、显式基准、空输入、重复读取、未授权、分块 UTF-8 和 1 MiB 文档边界。大于 1 MiB 的二进制附件可单独交接；失败和取消后暂存释放。嵌入动作读取宿主 stdin 的次数为零。

## Open Questions

已确认：一次调用只有一个 stdin 读取方。多个字段共享内容时由调用方先准备可复用的内容引用，冲突在再次读取前报告。
