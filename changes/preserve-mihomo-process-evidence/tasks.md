# Tasks

以合成快慢帧和同包消费代码核对归因依据，保持 JR 摘要边界。

## Readiness

- [ ] 0.1 按 [#17](https://github.com/zxyycom/just-run/issues/17) 复现冲突、慢帧失败和快帧丢行。核对原包类型、旧回退样例及精确形状依赖，定下兼容入口。

## Implementation

- [ ] 1.1 统一两种投影的名称筛选与局部异常处理，区分缺项和坏类型，保留有效身份、链、主机、字节与行序。
- [ ] 1.2 快帧裁剪前保留必要的有效性信息；同步受信 Node 类型、用法、旧字段边界和迁移样例。

## Verification

- [ ] 2.1 用模拟管道覆盖名称一致、冲突、大小写、`unknown`、单侧非字符串和非法路径。注入 `network` 对象、`destinationIP` 数组和坏计数，核对无错误归因、无总量损失或校验放宽。
- [ ] 2.2 运行 `bun run gate --plugin extensions/mihomo` 和 `node plugins/extensions/mihomo/test/mihomo.integration.ts`。用同包核对旧调用、新类型、请求次数、四字段摘要和错误脱敏。
- [ ] 2.3 按[知识交接](../../docs/records/README.md#交付前反查)记录兼容取舍与实际平台，区分离线协议证据和真实 Windows 环境，整理原用例的复验结果。
