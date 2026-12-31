# Tasks

以合成快慢帧和同包消费代码核对两份进程名依据、旧回退与 JR 摘要。

## Readiness

- [x] 0.1 按 [#17](https://github.com/zxyycom/just-run/issues/17) 复现冲突、慢帧失败和快帧丢行。核对原包类型、旧回退样例及精确形状依赖，定下兼容入口。

## Implementation

- [x] 1.1 统一快慢帧的名称筛选与局部异常处理，区分缺项和坏类型，保留有效身份、链、主机、字节与行序。
- [x] 1.2 在证据快帧裁剪前标明其他字段是否有效；同步受信 Node 类型、[用法与迁移样例](../../plugins/extensions/mihomo/README.md#核对两份进程名)，说明默认回退边界。

## Verification

- [x] 2.1 用模拟管道覆盖名称一致、冲突、大小写、`unknown`、单侧非字符串和非法路径。注入 `network` 对象、`destinationIP` 数组和坏计数，核对无错误归因、无总量损失或校验放宽。
- [x] 2.2 运行 `bun run gate --plugin extensions/mihomo`（并入下方组合门禁）和同包专项，核对旧调用、新类型、请求次数、四字段摘要和错误脱敏。
- [x] 2.3 按[知识交接](../../docs/records/README.md#交付前反查)记录兼容取舍与实际平台，区分离线协议证据和真实 Windows 环境，整理原用例的复验结果。

## 离线验收证据

`aea3240` 实现显式投影，`8377554` 补充 `file:/` 回退的说明和回归。[兼容决策](../../docs/records/decisions/261231-separate-mihomo-process-evidence-from-attribution.md)（`79067c7`、`fd6710e`）为 `active/aligned`，裁剪前的有效性标记只适用于证据投影。

### 合成帧对照

Linux x86_64，Node 26.8.2、Bun 1.4.4、TypeScript 7.0.2。
从仓库根[复跑](../../docs/testing/integrations.md#独立插件与统计库) `node --test plugins/extensions/mihomo/test/mihomo.test.ts`，13/13 通过。

- 同一行给出 `Alpha.exe` 和 `C:/Lab/Beta.exe`，`2e0bcf7` 只给前者，`feba8b1` 的证据快慢帧都保留两名。示例判为冲突，仅大小写不同则一致。
- 改成 `process: 42`，旧版快帧该行变为 `null`、慢帧报错。证据投影给出 `invalid` 与 `Beta.exe`，字节和位置不变。改为 `unknown` 则是 `missing`，仍保留尾名。
- 独立复验中，`/usr/bin/env ./helpers/Baker.exe` 和 `cmd.exe/c` 的参数不再被当成尾名；目录 `OneDrive - Lab` 下的尾名与 `Baker - Test.exe` 仍保留。
- 名称类型错误叠加 `network: {}` 或 `destinationIP: []`，默认快帧该行是 `null`，证据快帧标记 `false` 并保留 3 字节，慢帧拒绝。负计数不变成零；缺累计量时快帧仍失败。

### 同包与门禁

- `79067c7`、`feba8b1`（pnpm 11.9.0）均运行 `node plugins/extensions/mihomo/test/mihomo.integration.ts`，退出 0。
  每版用同一 tgz 验证：慢读 3 次 GET，快读每帧 1 次，JR 只读 1 次、只给四字段，拒绝错误不带原文。
- 旧类型与新版默认类型双向可赋值。使用 `withProcessEvidence` 的样例在基线包报 TS2305。最终包实际加载 `observe.d.mts`，三代消费样例均通过。各版均标为 0.1.0，以提交区分。
- `9f1f582`（WSL2，pnpm 12.4.2）运行 `bun run gate --all --plugin extensions/mihomo --plugin extensions/system-one`，退出 0。
  主线、声明检查和两插件均通过。Mihomo 目录与 `feba8b1` 无差异。

身份、管道和连接均为替身。未验 Windows 实机、真实 Verge 管道、外部服务或部署；同形的路径和命令仍需调用方核实来源。
