# Tasks

确认回执边界，用模拟上游验证单件读取和本机交付。

## Readiness

- [x] 0.1 核对只读权限、单件回执、无覆盖发布和外部分享的区别。

## Implementation

- [x] 1.1 贯通命令、两个 Node 入口和签名 GET，先验证域和限额。
- [x] 1.2 流式校验长度与摘要，在新路径交付，处理竞争、取消和清理。

## Verification

- [x] 2.1 用模拟读权限核对移走原件、缺件、错域、截断、超长、错内容和异常清理。
- [x] 2.2 在隔离制品复验 CLI 和 Node 的回执取回，补齐使用及复跑说明。

### 验收记录

Linux x86_64（WSL2），Node 26.8.2、Bun 1.4.4、pnpm 11.9.0；使用隔离目录、合成数据和模拟 GET。未在真实 R2 或 Windows 验证。

- 按[对象存储联验](../../docs/testing/integrations.md#私有-r2-对象存储)复跑源码 41/41、构建产物 10/10，`bun run gate --all --plugin object-store` 12/12。移走原件后，命中和空索引都只发 GET；命中后远端返回 404 时不补传。错误域、多件、超过限额及目录路径均在请求前被拒。
- 截断、超长、等长错内容、断流、取消均未交付残件；竞争创建的目标内容保持不变。另用 `prlimit --fsize=524291:524291` 限制下载写入，失败后输出目录为空；注入交付后的 unlink 失败，诊断区分已交付状态，原目标内容完整。
- 用 `bun run build` 构建 JR，`global-jr pack` 打包插件。移走临时作者目录、从 PATH 排除 Bun 后，独立项目离线 `global-jr add` 并改挂为 `storage`。`jr storage check --env` 返回一件 5 字节；包内 `access.mjs` 可复用 SQL、签发 2 小时链接并取回相同字节。另在回环 HTTP 试验中取回 80 MiB 并核对摘要。
- 已交接[命令与回执](../../plugins/object-store/README.md#取回单件)、[Node 调用](../../plugins/object-store/integration.md#在受信-node-进程内出链)和[讨论结论](../../docs/records/issue-drafts/261224-object-retrieval.md#结论与去向)。
