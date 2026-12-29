# 在 JR 项目中组合 System One

在消费项目里挂载 `jr review judge models`，用本机固定回答验证发送和统计回调。查询、检查和模拟发送都无需 Magpie 或 Metrics。

## 挂载命令并检查题目

准备 Node.js 24.18+、JR、pnpm 11.9.0 和 tar。将 `JR_HOME`、`HOME`（Windows 用 `USERPROFILE`）指向独立的绝对路径。

在新的消费项目根目录放入 `system-one.tgz` 和 `package.json`（如 `{"name":"consume","private":true}`）。先写 `jr.yaml`：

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

将下面的请求保存为 `check.yaml`，运行 `global-jr run check.yaml`。结果应有 `mode: check`，不含 `via`：

```yaml
run:
  $system-one.check:
    format: vercel
    model: google/gemini-decision-2
    input: 包裹已签收。
    questions:
      arrived: {boolean: 包裹已送达吗？}
```

想在选定模型前[匹配路线](../README.md#按整份请求匹配)时，可改用 `$system-one.match` 并传入[材料、题目和筛选条件](match.yaml)。预览检查[顶层字段与筛选条件](../resources/schemas/match-preview.schema.json)，执行该只读动作才检查全部题目与材料声明。

## 换用自己的发送和统计动作

把 [transport.mjs](offline/transport.mjs) 和 [request.yaml](offline/request.yaml) 复制到消费项目根目录。在 `jr.yaml` 的 `plugins` 中加入 `offline: ./transport.mjs`，保留已有的 `system-one` 绑定。

先设 `SYSTEM_ONE_METRICS_DISABLED=1`，再运行 `global-jr run request.yaml`。`via: {$offline: {}}` 使用固定回答，预期为 `answers.arrived: {type: boolean, probability: 1}`。

要观察这次尝试，在 `plugins` 中绑定 `observe: ./observe.mjs`，并在 `request.yaml` 的 `via` 旁加 `onAttempt: {$observe: {}}`。例如让 `observe.mjs` 只在诊断流输出通道和状态：

```js
export default function observe({ via, outcome }) {
  console.error(via, outcome);
  return null;
}
```

清除 `SYSTEM_ONE_METRICS_DISABLED`，确认隔离环境没有其他停记设置，再运行同一请求。诊断流应输出 `$offline ok`，结果中的答案不变。执行时校验[统计字段](../resources/schemas/attempt.schema.json)，回调完成后才返回；[停记开关](../README.md#可选统计)优先于回调。

## 预览 Magpie 批次

[模型对比](compare-models.yaml)、[文本批次](text-batch.yaml)和[媒体批次](media.yaml)使用 `$magpie.native`。在消费项目中直接接入 Magpie（例如 `global-jr add ./magpie.tgz --in .`）。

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

在受信的 JR 源码仓中操作，另需 Bun。制包时用 TypeScript 7 为 `/inspect` 生成类型声明。review 示例绑定了 Magpie，但无需启动它。安装插件包不需要仓库开发工具或 Magpie。

1. 在仓库根目录运行 `bun run setup:dev` 恢复开发工具，再运行 `bun run setup:plugin extensions/system-one`。

   `setup:plugin` 为 review 示例准备 Magpie 开发包。该包只公开 JR 动作 `native`，不提供 Node 子路径。
   脚本用 tar 将开发包解到 `plugins/extensions/magpie/.local/system-one`，再按锁安装 System One 工作区依赖。

   重跑只替换带开发标记且内容未改的目录。若提示有未受管内容或遗留备份，先核对并移走相应目录。

2. 在 `plugins/extensions/system-one` 用 `global-jr pack ../system-one.tgz` 交付插件包，或用 `global-jr build` 生成独立命令。
3. 从源码的 `plugins/extensions/system-one/examples/review` 复跑。沿用隔离设置，设 `SYSTEM_ONE_METRICS_DISABLED=1`，以免合成执行写统计。这里直接引用 System One 清单，另行绑定 Magpie 和模拟通道：

```powershell
jr review judge models
global-jr run delivery '包裹已送达。'
global-jr run ../offline/request.yaml
global-jr preview --in . ../compare-models.yaml
```

[签收题](review/delivery.yaml)从 `$input` 取原文，返回 `mode: check`。第三条运行合成通道；最后一条只预览[两个模型的任务](compare-models.yaml)，改用 `run` 会发送材料，可能计费。
