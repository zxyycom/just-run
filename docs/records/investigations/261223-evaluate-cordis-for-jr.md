---
title: "Cordis 与 JR 协作实测：服务重挂、在途调用与释放确认"
id: "261223-evaluate-cordis-for-jr"
formedAt: "2026-12-23T02:05:42Z"
question: "DSH 版和上游 Cordis 能替 JR 处理哪些依赖变化？插件卸载后，未完成的调用和资源由谁负责？"
tags:
  - "cordis"
  - "deepseek-harness"
  - "embedding"
  - "just-run"
  - "lifecycle"
  - "plugins"
relations: []
---

## 形成时背景

DeepSeek Harness（DSH）把 Agent 循环、工具和模型分别装成插件。JR 也通过[插件组合命令](../../../jr.yaml)。要判断两者能否共用运行时，先看一个具体操作：服务 A 换成 B，谁负责重新订阅，A 已经发出的工作又由谁处理？

## 调查目的

单独验证 Cordis 核心包能提供的能力，对照 JR 的实例管理和托管恢复。评估替换方案时，可接着读[三版核心与 DSH 定制的选型报告](261223-trace-cordis-and-dsh-lifecycles.md)。

## 调查范围与依据

- 2026-12-23，Linux x86-64，Node.js 26.8.2、pnpm 12.4.2、Bun 1.4.4。JR `db4e855`，调度内核 `83bd051`。使用独立临时目录、`JR_HOME` 和合成输入。
- 核心包：[`@deepseek-ai/cordis@4.2.1`](https://registry.npmjs.org/@deepseek-ai/cordis/4.2.1) 与 [`cordis@4.0.0-rc.16`](https://registry.npmjs.org/cordis/4.0.0-rc.16)。用 Node 分别运行，未加载 DSH 的配置插件或启动完整 CLI。
- JR 源码工作流：[按需加载](https://github.com/zxyycom/just-run/blob/db4e855a8999bab5c697f3f16f8ec012df57e725/workflows/targeted-loading.ts) 16 项、[生命周期](https://github.com/zxyycom/just-run/blob/db4e855a8999bab5c697f3f16f8ec012df57e725/workflows/lifecycle.ts) 13 项、[实例占用](https://github.com/zxyycom/just-run/blob/db4e855a8999bab5c697f3f16f8ec012df57e725/workflows/instance-usage.ts) 9 项及[宿主换版恢复](https://github.com/zxyycom/just-run/blob/db4e855a8999bab5c697f3f16f8ec012df57e725/workflows/host-bindings.ts)通过。运行方式及打包样本见随附资源。

## 调查结果与边界

**两个核心包都能在服务替换后重建监听。** 对已交给 JR 的动作，调用者仍要决定是否等待完成；资源能否归还，要另查清理结果。首轮结果支持保留 JR 的动作和托管契约。

### 更换服务时谁重接

让消费者用 `inject: ["feed"]` 声明依赖。起初缺少 `feed`，再依次挂上、撤下 A 和 B，每次操作后发一次事件。两版都只收到 A、B 各一次，空窗期没有误收。相比之下，JR 的 [`createLifecycle`](../../../packages/runtime/lifecycle.ts) 会在装配时报告 `未绑定依赖：view -> feed`，便于及早发现固定依赖的配置错误。

也可以只让部分功能跟着服务启停。按 [DSH 设置插件的用法](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/settings/settings/README.md#use-this-package)，在父插件中用 `ctx.inject(["settings"], ...)` 注册子插件。DSH 版核心实验中先后接入并撤下两个设置服务。子插件启动和清理各两次，父插件只启动一次，五次业务事件全部收到。

### 卸载后旧调用何时完成

让 DSH 版监听器调用同一 [JR 本地运行时](../../../packages/runtime/runtime.ts) 的 `count` 动作。A 发来 `hello` 后暂停动作，撤下 A，空窗期发送 `gap`，挂上 B 后发送 `abc`。两组都没有执行 `gap`。

| 清理策略与放行时点 | 观察到的顺序 |
| --- | --- |
| 只退订，等 B 返回再放行 A | A 卸载完成 → B 返回 3 → A 返回 5 |
| 清理时等待已发出的调用，确认卸载仍在等待后放行 A | A 返回 5 → A 卸载完成 → B 返回 3 |

单独运行 JR 宿主换版实验时，旧绑定原件缺失或内容变化会使旧单保持 `unconfirmed`，新绑定仍可用。补回原件后，日志末段为 `发查17`：只发一次，恢复时按 17 号查询。这依靠[提交时固定绑定](../decisions/261216-freeze-hosted-bindings-per-submission.md)。

### 如何判断就绪和释放

Cordis 把每次挂载表示为一个运行实例（Fiber）。对同一操作，两个发行包的完成信号有差异。

| 操作 | DSH 版 4.2.1 | 上游 4.0.0-rc.16 |
| --- | --- | --- |
| 缺少 `feed` 时 `await view` | [正常返回](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/vendor/cordis/src/fiber.ts#L771-L781)，状态仍为 `PENDING` | [以 `PENDING` 拒绝](https://github.com/cordiverse/cordis/blob/9aba57ae1d6d648926535838a08f19ab2a0e3cd7/packages/core/src/fiber.ts#L533-L560)，提供服务后仍能激活 |
| 清理函数抛错后等待 `fiber.dispose()` | 正常完成，错误送到日志导出器 | 正常完成，错误送到组件注册表的 `error` 监听器 |

对照 JR，让占 1 份额度的实例在 `stop` 中抛错。`app.close()` 拒绝，实例显示 `unconfirmed`，额度仍占 1 份；模拟核实并调用 `confirmReleased(ticket)` 后才归零。因此，若把 Fiber 卸载完成直接当作[资源已释放](../decisions/261219-account-for-instance-usage-separately.md)，下一项工作可能过早获准执行。

## 随附资源

- [两版核心的重接复现脚本、隔离范围与打包测量](./_resources/261223-evaluate-cordis-for-jr/core-experiments.md)
