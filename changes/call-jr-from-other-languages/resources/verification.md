# Python 与 Rust 客户端验收

在 Windows 上运行 `node workflows/clients.ts`，由仓库外的 Python 3.12 虚拟环境和 Rust 1.96 消费项目调用临时回环服务。用同一份[协议样本](../../../workflows/clients/protocol.json)复核两端行为。客户端仅连接受信回环地址；没有发布到公共包源。

- 互换提交和查询方，逐项检查原单、同号冲突、首次回包丢失和实际外发次数。暂停、取消、超时、业务失败与受理不明各自可辨。
- 先核对实例，再使用同一连接发送授权。错实例、缺失或重复身份头时不发送凭据。35 组异常响应覆盖分块分隔符和结束空行、损坏回包、数值边界及未知状态。
- 语言项目各自安装、运行原生测试并编译或执行文档样例。Rust 消费方合并 `arbitrary_precision` 后小数仍是数值。公开描述的类型提示试验记录在[协议说明](../../../docs/clients.md#类型提示试验)，不以生成类型替代服务校验。

与 JR 客户端的 `service-client`、中断接续的 `recover` 一起核对，保留[按环境执行](../../../docs/records/decisions/261218-select-execution-by-environment.md)和[等待语义](../../../docs/records/decisions/261218-separate-waiting-from-hosting.md)。
