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

把 [transport.mjs](offline/transport.mjs) 和 [request.yaml](offline/request.yaml) 复制到消费项目根目录。
在 `jr.yaml` 的 `plugins` 中加入 `offline: ./transport.mjs`，保留已有的 `system-one` 绑定。

先设 `SYSTEM_ONE_METRICS_DISABLED=1`，再运行 `global-jr run request.yaml`。
`via: {$offline: {}}` 使用固定回答，预期首项 `result` 中的 `answers.arrived` 为 `{type: boolean, probability: 1}`。

### 用事先保存的号码查回尝试

在 `plugins` 中加入 `observe: ./observe.mjs`，在 `request.yaml` 的 `via` 旁加 `onAttempt: {$observe: {}}`。
将以下内容保存为 `observe.mjs`，从[统计事件](../resources/schemas/attempt.schema.json)中只保存尝试号、通道和状态：

```js
import { appendFile } from "node:fs/promises";

export default async function observe({ attemptId, via, outcome }) {
  const file = new URL("./attempts.jsonl", import.meta.url);
  await appendFile(file, JSON.stringify({ attemptId, via, outcome }) + "\n");
  return null;
}
```

1. 保持[停记](../README.md#可选统计)，运行 `global-jr run request.yaml`。答案不变，`attempts.jsonl` 没有新增记录。
2. 清除 `SYSTEM_ONE_METRICS_DISABLED`，确认没有其他停记设置。运行 `node -p "crypto.randomUUID()"`，把结果记在本地。
   在 `via` 同级加上 `attemptId` 和 `details: true`，将刚才的号码填入 `attemptId`，保存文件。
3. 再运行 `global-jr run request.yaml`，核对首项 `result.attemptId`。即使不看回执，也能用事前保存的号码在 `attempts.jsonl` 找到一行，`via` 为 `$offline`，`outcome` 为 `ok`。
4. 仅在这个固定回答示例中，故意原样重跑一次。相同号码会命中两行，不能唯一归属。实际每次发送都应换新号。查不到记录也不能据此补发，见[按尝试号核对统计](../README.md#按尝试号核对统计)。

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
