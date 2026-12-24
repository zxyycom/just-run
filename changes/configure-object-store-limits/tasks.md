# Tasks

从受信策略贯通原件、上传、复查和签名，再用实际制品和大批次验证。

## Readiness

- [x] 0.1 对照 #13、确认缓存和链接时长决策，定位静态阈值与内存快照的约束。

## Implementation

- [x] 1.1 接通三类配置来源与各入口的三项限额，静态声明保留形状校验。
- [x] 1.2 按批限制内存、分块核验并发送独占快照，处理重复、失败与取消。
- [x] 1.3 分离确认时间与清理日期，支持动态 TTL 和日期未知的对象。

## Verification

- [x] 2.1 核对边界、无副作用失败、同额回执、签名时长、重试和清理。
- [x] 2.2 实测大批次的内容与顺序、内存和临时盘，复验 CLI、动作和 Node 制品，同步文档与决策。

### 验收记录

Linux x86_64（WSL2），Node 26.8.2、Bun 1.4.4、pnpm 11.9.0。隔离副本与 `004db5a` 的插件、文档和测试逐文件比对一致。仅使用合成内容、独立索引和模拟存储。

- `node --test tests/integrations/object-store*.test.ts` 41/41；`node tests/integrations/object-store-cli.integration.ts` 10/10。33 个位置在默认限额下被拒，调至 64 后 CLI 和 JR 动作可复查。另实测路径与附件在 10 MiB 单件和 64 MiB 总量处通过、多 1 字节拒绝。末项越限无远端请求。
- 同一回执剩余约 40 分钟时，5 分钟可签、2 小时被拒。未报告清理日期可以签，旧索引、异常日期和签名期间过期均有对照。定长 PUT 收齐最后一块但未通知 EOF 可成功，提前响应且字节不足不采信。短写、取消和文件大小限制触发的写入失败后快照均释放。
- `node tests/integrations/object-store-large.integration.ts`：两路并发，按 A、B、A 输入 96 和 80 MiB，仅 2 次 PUT，保留三处引用，去重后 184549376 字节。首次 HEAD 时替换 B，接收端仍收到原摘要；复查、出链和取回 B 均通过。
- 8 + 6 MiB 对照 96 + 80 MiB：RSS 峰值 141.0 → 160.6 MiB，外部缓冲 53.9 → 70.6 MiB，两项增量均小于 128 MiB；上传临时盘 6 → 176 MiB，低于 200 MiB 预算且无残留。按[联验口径](../../docs/testing/integrations.md#私有-r2-对象存储)抽样，不是生产内存上界。
- `bun run gate --all --plugin object-store` 12/12；`node tests/projects/capabilities.integration.ts --plugin object-store` 检查 25 个项目、191 个公开入口。已同步[部署配置](../../plugins/object-store/README.md#配置限额和链接时长)与[出链决策](../../docs/records/decisions/261224-separate-link-ttl-from-object-expiry.md)。未访问真实 R2 或验证 Windows。
