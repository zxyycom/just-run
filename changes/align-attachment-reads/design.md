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
取件与补传遵循[交接边界](../../docs/records/decisions/261218-separate-submission-from-input-transfer.md)：发单前失败不应被当作业务受理不明。

## Risks / Trade-offs

两次请求之间内容可能变化，一致性只讨论相同现场。发出响应头以后发生断流只能终止传输，不能再改写状态码。404 表示当前没有可用副本，不保证下一次写入成功。

## Open Questions

无阻塞项。用可控故障验证读取失败，避免依赖当前用户能否绕过目录权限。
