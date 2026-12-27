# Proposal

围绕 [#25](https://github.com/zxyycom/just-run/issues/25)，先验证 Node 应用能否靠分阶段构建和现有资源清单完成离线交付，再决定 JR 还需要判断什么。

## Why

同样的 `SELECT 1;` 换成 `.sql` 或无后缀文件就失去跨平台资格。一个只随包复制的错误样本叫 `jr.yaml`，甚至会阻止本机安装。
[打包和安装对照](../../docs/records/investigations/261227-review-delivery-and-execution-boundaries.md)说明继续补后缀无法解决两种误判。

## Outcome

插件作者交付可独立使用的 Node 入口，应用作者复用已构建的入口和资源，接收方仅凭兼容的 Node 安装和启动。新增普通资源格式不用修改 JR，也不要求用户逐文件申报类型。

在 JR 和应用都声明可移植、无其他限制的样本中，外置 `schema.sql`、`schema.txt`、无后缀文本和构建时内联的同一份 SQL 都应获得 `2/any`，且读到的内容一致。真实的运行条件仍能阻止不兼容安装。
