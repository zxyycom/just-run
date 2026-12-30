# Design

由存储层说明有没有可取的副本，HTTP 层表达客户端应采取的动作。

## Context

[verified](../../plugins/service/state/blobs.ts)供 has 和 get 共用，store 也调用 has。当前非普通文件与缺件都没有句柄，get 抛出的普通异常被映射到 500。
[调用方](../../plugins/service/client.ts)只在 HEAD 404 后补传。

## Goals / Non-Goals

保留布尔查询与流式读取两个接口。不建立通用存储框架，不改任务重提、授权或提交身份。

## Decisions

### Intended Change

只将定位、打开时的缺失和完整读取后的摘要不符归为无副本。非普通文件、权限与读取故障向上传播。
get 用可区分的缺件错误，路由只在对应操作中映射它；不要捕获所有异常改成 404，也不要依赖错误文案。

### Resulting Impacts

复用校验通过的同一文件句柄，从头回读，不在 GET 前再调用 has。各失败路径释放句柄。
若客户端在校验期间断开，写回时管道可能无法接管下载流。路由取得流后负责释放，也覆盖管道未建立的情况。
取件与补传遵循[交接边界](../../docs/records/decisions/261218-separate-submission-from-input-transfer.md)：发单前失败不应被当作业务受理不明。

## Risks / Trade-offs

两次请求之间内容可能变化，一致性只讨论相同现场。发出响应头以后发生断流只能终止传输，不能再改写状态码。404 表示当前没有可用副本，不保证下一次写入成功。

## Open Questions

无阻塞项。用可控故障验证读取失败，避免依赖当前用户能否绕过目录权限。

## Implementation Observations

在 Linux x86_64、Node 26.8.2 的独立目录和回环服务中，固定同一身份和 `hello` 的摘要。
`29f11b0` 的服务路由和存储对缺件、等长错件、目录占位都返回 HEAD 404、GET 500。将正确内容补回错件后，两者均为 200，下载字节一致。

在 `1d47760` 对应的源码和 Bun 1.4.4 构建的单文件上复查：

- [回环回归](../../tests/service/attachment-reads.test.ts) 7 项通过，换回旧路由和存储后 4 项失败。缺件和等长错件均为双 404，补回后双 200。目录占位、打开权限不足和校验途中读取失败均为双 5xx，错误响应未带存储路径。
- 用 `batch submit --inputs` 补回错件时，服务收到一次附件 PUT 和一次发单。复用正确副本只发单。目录占位和权限故障时均止于 HEAD。用 `service fetch` 取回的字节一致，已有目标保持原样；模拟 HTTP 200 后断流，即使已收字节的摘要匹配，客户端仍非零退出且未留下文件。
- 临时探针观察到正常 GET 只打开一次、校验一次。校验期间断开客户端，旧版在管道未接管时留下句柄，新版下载流关闭且句柄已释放。
- `bun run gate --low-memory --scope service --scope execution --scope hosting` 选中 8 项全部通过，另 4 项未选。完整 `bun run check`、源码服务客户端专项和单文件服务专项均通过。未在 Windows 复验。
