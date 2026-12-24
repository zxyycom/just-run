# 在 JR 项目中组合 System One

## 在消费项目中挂载命令和动作

准备 Node.js 24.18+、JR、pnpm 11.9.0 和 tar。消费方无需 System One 源码。把 `system-one.tgz` 放在已有 `package.json` 的消费项目根目录，先写 `jr.yaml`：

```yaml
name: consume
version: 1.0.0
exports:
  cli:
    review:
      commands:
        judge: system-one#cli/system-one
```

仅查模型和检查示例请求时，可[跳过两个可选包](../README.md#在-jr-项目中复用)。若还要用 Magpie 做单次发送，可在消费项目的 `pnpm-workspace.yaml` 中映射本地包，只跳过 Metrics：

```yaml
overrides:
  "@just-run/magpie@0.1.2": file:./magpie-0.1.2.tgz
ignoredOptionalDependencies:
  - "@just-run/metrics"
```

在消费项目根目录执行 `global-jr add ./system-one.tgz --project .`。JR 会添加 `plugins.system-one` 绑定。再运行 `jr review judge models` 查本地模型。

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

- 只想[匹配路线](../README.md#按整份请求匹配)时，`$system-one.match` 直接接收[材料、题目和筛选条件](match.yaml)。预览检查[顶层字段与筛选条件](../resources/schemas/match-preview.schema.json)，运行时再校验材料和题目。
- 改用 `$system-one.check-media` 还会读取附件。两种检查均可省略 `via`；指定 `via` 或 `onAttempt` 时，JR 校验绑定但不调用。
- 改为 `$system-one` 执行时必须加 `via`。通道接收[编码后的请求](../resources/schemas/transport.schema.json)，负责账户选择、认证与传输，返回含 `answers` 的原始 JSON，失败时直接报错。用 `$magpie.native` 时还要在[消费项目中显式绑定 Magpie](../README.md#预览-magpie-批次)。

## 双缺包离线组合

随包的 [offline 项目](offline/jr.yaml)直接绑定本插件和合成发送动作，不依赖 Magpie 或 Metrics。在隔离设置的进程设置 `SYSTEM_ONE_METRICS_DISABLED=1`，从该目录运行 `global-jr run request.yaml`，结果应包含 `arrived` 的 boolean 答案，不访问网关。

## 换用自己的发送和统计动作

把 [transport.mjs](offline/transport.mjs) 和 [request.yaml](offline/request.yaml) 放在项目根目录，在 `plugins` 中加入 `offline: ./transport.mjs`。运行 `global-jr run request.yaml`，`via: {$offline: {}}` 会用固定回答模拟签收。

要改用自己的统计动作，在 `plugins` 中绑定 `observe: ./observe.mjs`，并在 `request.yaml` 的 `via` 旁加 `onAttempt: {$observe: {}}`。例如让 `observe.mjs` 只在诊断流输出通道和状态：

```js
export default function observe({ via, outcome }) {
  console.error(via, outcome);
  return null;
}
```

执行时校验[统计字段](../resources/schemas/attempt.schema.json)，回调完成后才返回。停记开关优先于回调，见[可选统计](../README.md#可选统计)。

## 同一进程连续检查

将 [runtime.mjs](runtime.mjs) 放在已提供 `@just-run/runtime` 的消费项目根目录，运行 `node runtime.mjs jr.yaml`。示例只打开一次受信项目，连续调用两次 `system-one.check`，每行输出一份检查结果，最后关闭项目。

## 从源码打包和试跑完整示例

插件作者另需 Bun。开发环境使用 Magpie 的打包入口和 Metrics 的编译产物，消费项目仍可分别省略它们。

1. 从 JR 仓库根目录运行 `bun run setup:dev`，再运行 `bun run setup:plugin system-one`，自动准备两个依赖及 review 项目。
2. 进入 `plugins/system-one`，用 `global-jr pack ../system-one.tgz` 交付插件包，或用 `global-jr build` 生成独立命令。
3. 进入 `examples/review` 试跑。这里直接引用 System One 清单，另行绑定了 Magpie 和模拟通道：

```powershell
jr review judge models
global-jr run delivery '包裹已送达。'
global-jr run ../offline/request.yaml
global-jr preview --project . ../compare-models.yaml
```

[签收题](review/delivery.yaml)从 `$input` 取原文，不指定发送通道。最后一条只预览[两个模型的任务](compare-models.yaml)；改用 `run` 会发送材料，可能计费。
