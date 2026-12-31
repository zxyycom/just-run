# 在 JR 项目中组合 System One

在消费项目里[挂载命令并检查题目](#挂载命令并检查题目)，再用固定回答[验证发送和统计回调](#换用自己的发送和统计动作)。这两步无需 Magpie 或 Metrics。需要预览真实通道的批次时，再[接入 Magpie](#预览-magpie-批次)。

## 挂载命令并检查题目

准备 Node.js 24.18+、JR、pnpm 11.9.0 和 tar。将 `JR_HOME`、`HOME`（Windows 用 `USERPROFILE`）指向独立的绝对路径。

在新的消费项目根目录放入完整插件包 `system-one.tgz` 和 `package.json`（如 `{"name":"consume","private":true}`）。先写 `jr.yaml`：

```yaml
name: consume
version: 1.0.0
exports:
  cli:
    review:
      commands:
        judge: system-one#cli/system-one
```

在消费项目根写好 `pnpm-workspace.yaml`，省略可选的 Metrics 包：

```yaml
ignoredOptionalDependencies:
  - "@just-run/metrics"
```

执行 `global-jr add ./system-one.tgz --in .`，JR 会添加 `plugins.system-one` 绑定。运行 `jr review judge models` 查本地模型。

不挂载命令时，也可用 `global-jr exec --in . --from system-one -- system-one models`。

### 用动作或命令检查同一题目

将下面的 JR 请求保存为 `check.yaml`，运行 `global-jr run check.yaml`。首项 `result` 应有 `mode: check`、`questions: [arrived]`，不含 `via`：

```yaml
run:
  $system-one.check:
    format: vercel
    model: google/gemini-decision-2
    input: 包裹已签收。
    questions:
      arrived: {boolean: 包裹已送达吗？}
```

`$system-one.check` 可从只读动作取得文字。它检查型号、题目和材料声明，不读附件、不发送。
用挂载命令 `jr review judge <file>` 检查时，只把 `$system-one.check` 下的[单次数据](../README.md#检查单次输入)保存为文件，不带 `run` 或动作表达式。

要先[匹配路线](../README.md#按整份请求匹配)，给 `$system-one.match` 传[材料、题目和筛选条件](match.yaml)。预览只查[外层字段与筛选条件](../resources/schemas/match-preview.schema.json)。
执行时才检查全部题目和材料声明，还可能为[读取快照设置](../docs/settings.md#受信本机设置)执行取值动作。

## 换用自己的发送和统计动作

项目自己绑定发送动作，无需配置单次命令的默认通道。先隔离 JR 设置，选择试跑目录：

- **消费项目**：把 [transport.mjs](offline/transport.mjs) 和 [request.yaml](offline/request.yaml) 复制到根目录。
  在 `jr.yaml` 的 `plugins` 中加入 `offline: ./transport.mjs`，保留已有的 `system-one` 绑定。独立命令未附插件根清单，须另备已绑定插件的项目。
- **完整包或已准备依赖的源码**：也可直接进入 [offline](offline/jr.yaml)，其清单用 `../../jr.yaml` 引用插件。修改示例时用自己的消费项目副本。

先设 `SYSTEM_ONE_METRICS_DISABLED=1`，再运行 `global-jr run request.yaml`。
`via: {$offline: {}}` 使用固定回答，预期首项 `result` 中的 `answers.arrived` 为 `{type: boolean, probability: 1}`。

### 用事先保存的号码查回尝试

在消费项目的 `plugins` 中加入 `observe: ./observe.mjs`，在 `request.yaml` 的 `via` 旁加 `onAttempt: {$observe: {}}`。
将以下内容保存为 `observe.mjs`，从[统计事件](../resources/schemas/attempt.schema.json)中选取核对字段：

```js
import { appendFile } from "node:fs/promises";

export default async function observe({ attemptId, via, stage, outcome, textBytes, attachmentBytes, requestBytes }) {
  const file = new URL("./attempts.jsonl", import.meta.url);
  const row = { attemptId, via, stage, outcome, textBytes, attachmentBytes, requestBytes };
  await appendFile(file, JSON.stringify(row) + "\n");
  return null;
}
```

1. 保持[停记](../README.md#可选统计)，运行 `global-jr run request.yaml`。答案不变，`attempts.jsonl` 没有新增记录。
2. 清除 `SYSTEM_ONE_METRICS_DISABLED`，确认没有其他停记设置。运行 `node -p "crypto.randomUUID()"`，先在本地保存号码。
   在 `via` 同级加上 `details: true` 和 `attemptId`，将刚才的号码填入 `attemptId`。
3. 运行 `global-jr run request.yaml`，核对 `result.attemptId`。用事前号码在 `attempts.jsonl` 找到一行：
   通道 `$offline`，阶段 `done`，结果 `ok`，文字 18 + 21 = 39 字节，附件 0 字节。
4. 仅在这个固定回答示例中，故意原样重跑一次。相同号码会命中两行，不能唯一归属。实际每次发送都应换新号。查不到记录也不能据此补发，见[按尝试号核对统计](../README.md#按尝试号核对统计)。

遇到 `outcome: failed` 时，查看 `stage` 区分通道调用（`transport`）和解码（`decode`）失败。

### 在本地按题单分组

继续用 `$offline` 和 `$observe`，固定回答只验证请求和统计。准备两张文件大小不同的合成 JPEG，命名为 `a.jpg`、`c.jpg`，将 `SYSTEM_ONE_MEDIA_ROOT` 指向所在目录的绝对路径。

保留 `via`、`onAttempt` 和 `details: true`。把 `request.yaml` 中 `$system-one` 下的协议、型号、输入和题目换成：

```yaml
format: openrouter
model: typesafe/jev-1.16
input: [查看标记。, {file: a.jpg}]
questions:
  arrived: {boolean: 包裹已送达吗？}
```

每行都从这份输入开始。**每次先生成新号**，在调用方本地表保存「号码 → 组」，只把新号填入 `attemptId`。组名不写进请求。

| 尝试 | 修改 | 本地组 | `textBytes` | `attachmentBytes` |
| --- | --- | --- | --- | --- |
| A | 原样 | 送达 | 36 | a.jpg 原始长度 |
| B | 题面换成“包裹已退回吗？” | 退回 | 36 | a.jpg 原始长度 |
| C | 只把图片换成 c.jpg | 送达 | 36 | c.jpg 原始长度 |
| D | 题面换成“包裹已送达了吗？” | 加字 | 39 | a.jpg 原始长度 |

每行先把动作名临时换成 `$system-one.check-media`，运行 `global-jr run request.yaml`，对照[输入量](../README.md#比较输入量)。预检不追加统计。
再还原为 `$system-one` 运行，按号码查 `attempts.jsonl` 和本地表。A、B 等长仍属不同组；A、C 同组但用不同号码。

### 预检拆题后的重复文字

沿用 A 的材料和型号，动作改用 `$system-one.check-media`，把 `questions` 换成：

```yaml
questions:
  marks:
    choice: 包裹有何标记？
    options: {delivered: 送达, returned: 退回}
    limit: 2
    fallback: boolean
```

运行 `global-jr run request.yaml`，应见 `upstreamQuestions: 2`、`textBytes: 307`。材料 15 字节只计一次；本例两项各含题面 21、选项 6、合成指令与分隔符 119 字节。
此处只预检，`$offline` 的固定回答仅适配前面的 `arrived` 判断题。

## 预览 Magpie 批次

[模型对比](compare-models.yaml)、[文本批次](text-batch.yaml)和[媒体批次](media.yaml)使用 `$magpie.native`。准备公开 JR 动作 `native` 的插件包，单选 Node 模块 `./native` 的包不能提供这个动作。
在消费项目中运行 `global-jr add ./magpie.tgz --in .`。

确认项目的 `plugins` 使用 `system-one` 和 `magpie` 两个别名，包绑定分别为 `{package: "@just-run/system-one"}` 和 `{package: "@just-run/magpie"}`。

若采用其他别名，复制示例后修改其中的 `$system-one` 和 `$magpie.native`。

使用包安装的默认别名时，从消费项目根目录运行：

```powershell
$so = (global-jr deps system-one --in . | ConvertFrom-Json).directory
global-jr preview --in . (Join-Path $so examples/compare-models.yaml)
```

预览会展示两组含材料的输入。此步只需能加载项目和动作声明，无需启动 Magpie。

改用 `run` 会向供应商发送材料，可能计费。先取得外发和费用授权，再确认本机 Magpie 正在运行、账户可路由且支持所选型号。

## 同一进程连续检查

只有请求数据时，直接[导入 inspect](../README.md#在-node-中离线检查)。需要按项目绑定调用 `system-one.check` 时，在消费项目中安装 `@just-run/runtime`。

将 [runtime.mjs](runtime.mjs) 放在该项目根目录，运行 `node runtime.mjs jr.yaml`。示例打开一次受信清单，连续调用两次 `system-one.check`，每行输出一份结果，最后关闭运行环境。

## 从源码打包和试跑完整示例

仅在受信的 JR 源码仓中操作，另需 Bun。制包时用 TypeScript 7 为 `/inspect` 生成类型声明。只安装插件包时无需仓库开发工具。

1. 在仓库根运行 `bun run setup:dev` 和 `bun run setup:plugin extensions/system-one`。
   后者为 review 准备只公开 JR 动作 `native` 的 Magpie 包，再按锁恢复依赖。目录冲突见源码仓 `docs/development/setup.md`。
2. 在 `plugins/extensions/system-one` 用 `global-jr pack ../system-one.tgz` 交付插件包，或用 `global-jr build` 生成独立命令。
3. 进入源码的 `plugins/extensions/system-one/examples/review`。沿用隔离设置，设 `SYSTEM_ONE_METRICS_DISABLED=1`，避免写统计。以下命令无需启动 Magpie：

```powershell
jr review judge models
global-jr run delivery '包裹已送达。'
global-jr run ../offline/request.yaml
global-jr preview --in . ../compare-models.yaml
```

[签收题](review/delivery.yaml)从 `$input` 取原文，返回 `mode: check`。第三条运行合成通道；最后一条只预览[两个模型的任务](compare-models.yaml)，改用 `run` 会发送材料，可能计费。
