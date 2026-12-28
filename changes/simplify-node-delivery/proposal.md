# Proposal

本草案处理 [#25](https://github.com/zxyycom/just-run/issues/25)：纯 Node 离线安装包如何按实际运行要求判定可用平台。

## Why

同样的 `SELECT 1;` 换成 `.sql` 或无后缀文件就失去跨平台资格。一个只随包复制的错误样本叫 `jr.yaml`，甚至会阻止本机安装。
[打包和安装对照](../../docs/records/investigations/261227-review-delivery-and-execution-boundaries.md)说明继续补后缀无法解决两种误判。

## Outcome

在支持的目标平台上，仅凭兼容的 Node 和离线包即可安装和启动，无需恢复依赖。新增普通资源格式不必修改 JR，作者也无需逐文件申报类型。

- JR 和应用都声明可移植且无其他限制时，外置 `schema.sql`、`schema.txt`、无后缀文本和构建时内联的同一份 SQL 都应获得 `2/any`，读到的内容一致。
- 仅作样本的损坏 `jr.yaml` 不应阻止安装；真正参与解析的清单仍须校验。已知的运行条件冲突仍阻止不兼容安装。
