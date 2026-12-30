# Proposal

本计划处理 [#23](https://github.com/zxyycom/just-run/issues/23)：让附件查询和取回对同一存储现场给出一致、可行动的结果。

## Why

[回环 HTTP 对照](../../docs/records/investigations/261227-trace-runtime-and-attachment-failures.md#哪些附件失败可以补传)中，未上传和等长损坏的内容均为 HEAD 404、GET 500。摘要路径被目录占用时，HEAD 还会错误地诱发补传。

## Outcome

相同身份在现场不变时能区分内容正常、没有可用副本和存储故障。正常取回字节正确，失败不生成目标文件。

## Scope

### Intended Change

复用现有句柄校验，区分确实无副本与底层访问失败。由服务路由把可识别的缺件结果映射为 404。

### Resulting Impacts

核对 HEAD 补传、GET 下载、PUT 内部复用和发单前失败。保留授权、流式读取、响应脱敏及目标文件不覆盖行为。不改变上传内容与声明不符时的协议。

## Success Criteria

- 有效内容双 200；缺失和读完已确认摘要不符双 404，正确补传后双 200。
- 目录占位、权限或读取故障双 5xx，客户端不因此 PUT 或发单；错误不暴露存储路径。
- GET 不增加一次存在性探测或散列。断流及失败时不发布目标文件。

## Affected Owners

[附件存储](../../plugins/service/state/blobs.ts)、[服务路由](../../plugins/service/server.ts)、[客户端](../../plugins/service/client.ts)、[文件交接](../../plugins/service/docs/requests/files.md)、[附件回环测试](../../tests/service/attachment-reads.test.ts)及[输入测试](../../tests/execution/inputs.test.ts)。
