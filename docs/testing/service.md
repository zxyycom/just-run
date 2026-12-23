# 验证托管服务

[文档导航](../document-navigation.md) · [复跑入口](../development/guide.md#维护与复跑) · [隔离与证据](strategy.md#隔离与证据)

从 JR 根目录运行。服务演练需要可用的本机回环端口和独占临时目录。先按改动选一项；要验证构建结果，再[传入制品](#用制品复跑)。

## 选择源码工作流

| 要验收的行为 | 命令与观察点 |
| --- | --- |
| CLI 连接与回执 | [`node workflows/service.ts`](../../workflows/service.ts) 验证端口冲突、只连接、并发按需启动、同号冲突、暂停恢复与切版 |
| [按执行号控制](../hosting/executions.md) | [`node workflows/service.ts`](../../workflows/service.ts) 核对多选暂停后单项恢复，按原操作号查到两项当前状态；缺少 `executionControl: 1` 时不发控制请求 |
| 客户端动作重跑 | [`node workflows/service-client.ts`](../../workflows/service-client.ts) 核对回包丢失后续查和同号重放拿到同一新执行，按指定顺序查询新旧执行 |
| [改序和激活](../hosting/queue.md) | [`node workflows/service.ts`](../../workflows/service.ts) 对照 `--held` 和 `submitHeld`，核对 `queueVersion: 2`、普通用户改序或激活报 403、重用旧修订报 409。重启后 `resume` 不放行，按原身份激活并重放只执行一次 |
| 激活时同时改序和暂停旧项 | 按[两批计数示例](../hosting/queue.md#试跑改序和等待)手动核对 CLI 返回的两批回执和队列。进程内的占用、重启与回接另选[插队场景](scheduling.md#验证插队与回接) |
| 实例启停 | [`node workflows/instances.ts`](../../workflows/instances.ts) 查空实例、身份和受限上报；自动退出见[按需启动与安全闲退](#按需启动与安全闲退) |
| 跨项目提交和回执核对 | [`node workflows/service-client.ts`](../../workflows/service-client.ts) 从两个使用方查原单，区分中止等待、取消与受理不明。普通提交收到待激活回执时按受理不明处理；激活请求发出后改写参数，仍按发送时的 `submissionId` 核对回执。其他语言见[客户端验证](runtime.md#跨语言续查) |
| 动态接入 | [`node workflows/attachments.ts`](../../workflows/attachments.ts) 核对预览、授权、开发重载与退出；[`node workflows/attachment-delivery.ts`](../../workflows/attachment-delivery.ts) 在临时目录打包、本地发布并安装，移开作者目录后核对入口、规则与随包程序（离线 pnpm 11.9.0、Bun、tar） |
| 触发与时间 | [`node workflows/host-triggers.ts`](../../workflows/host-triggers.ts) 查宿主触发；[`node workflows/events.ts`](../../workflows/events.ts) 对比进程内回调、可控时钟、服务持久订阅、受限上报与只读采样 |
| 绑定与依赖 | [`node workflows/host-bindings.ts`](../../workflows/host-bindings.ts) 查同版重载、授权和隔离；[`node workflows/host-dependencies.ts`](../../workflows/host-dependencies.ts) 对照可选依赖、CommonJS 与 ESM 路径解析 |
| 故障与接续 | [`node workflows/faults.ts`](../../workflows/faults.ts) 用合成动作查跨批计数、重启后保留停发状态和恢复写入失败时不放行；[`node workflows/host.ts`](../../workflows/host.ts) 查保存、版本切换与原单接续；额度与快照故障见[保存和恢复](scheduling.md#验证保存和恢复) |

在 Windows 上，`host-bindings`、`host-dependencies` 和 `attachment-archive` 需要在临时目录中创建目录联接。

## 按需启动与安全闲退

运行 [`node workflows/idle.ts`](../../workflows/idle.ts)。脚本分两段，传入 CLI 文件只改变第二段安装的宿主程序：

1. **进程内源码**。直接调用源码 `serve`，用测试时钟和真实回环、检查点、实例锁检查借用与交接、暂停、订阅、上传、外部额度保活、健康检查不续期和到期重启去重。检查点失败时，端点和锁保留，迟到提交得到 503 和 `rejected`。传入制品也不会把这些断言切到制品。
2. **临时安装的子进程**。[安装夹具](../../workflows/idle-fixture.ts)默认写入加载源码服务的入口；指定文件时改为安装其副本。两种方式都用源码客户端检查两轮按需启动与自动退出、实例身份变化、手动启动时保持常驻，以及保存接续身份后异常退出、重启只查原单。启动标记 `launches` 的次数只在默认入口下断言。

## 区分两条恢复路径

- [配置绑定](../hosting/management.md#切换新提交的绑定)：[`node workflows/project-host.ts`](../../workflows/project-host.ts) 自建两版测试动作。更新锁后，`job` 仍使用 `1.0.0`；管理员按 `catalog.next` 注册后，新提交切到 `2.0.0`。重启时旧件缺失或摘要不符，旧版显示 `available: false`，中断项为 `unconfirmed`。补齐原件再重启，核对批次 `old` 中的动作只启动一次、按 `job-1` 接续一次。
- [动态接入](../hosting/recovery.md#保存和恢复)：[`node workflows/attachment-archive.ts`](../../workflows/attachment-archive.ts) 移开安装目录后仍能用受信归档接续。反向核对：归档缺件或同路径变更时，即使安装目录可用，也不能加载替代实现。

## 用制品复跑

已有默认构建时，单独验证 CLI 可运行 `node workflows/service.ts dist/just-run.min.mjs`。要复跑第二轮，按[保留第二轮制品](../development/build.md#保留第二轮制品)准备 `$cli` 和 `$second`。`workflows/build.ts` 退出时会清理临时产物。

在同一 PowerShell 会话的 JR 根目录逐条选用。下列脚本接收 **CLI 文件**，前两条检查[本地与跨进程准入](scheduling.md#选择准入场景)。最后一条另需离线 pnpm 11.9.0、Bun 和 tar。

```powershell
node workflows/entrypoints.ts $cli
node workflows/entrypoints-service.ts $cli
node workflows/service.ts $cli
node workflows/idle.ts $cli
node workflows/instances.ts $cli
node workflows/attachment-delivery.ts $cli
```

以下脚本接收**完整构建目录**。`events.ts` 使用随附插件与 CLI；`clients.ts` 使用随附文档和客户端，需先备齐[跨语言工具链](runtime.md#跨语言续查)。首装已在第二轮演练中执行过时可跳过 `bootstrap.ts`。

```powershell
node workflows/events.ts $second
node workflows/clients.ts $second
node workflows/bootstrap.ts $second
node workflows/delivery.ts $second
node workflows/service-delivery.ts $second
```

- [托管交付](../../workflows/delivery.ts)用构建目录里的 `just-run.min.mjs` 启动回环服务，核对附件授权和补传、中断后按原单接续而不重发、[按摘要取件](../hosting/files.md#按摘要取件)的内容与原件一致。
- [安装版服务动作](../../workflows/service-delivery.ts)会在临时目录发布和安装。核对仅凭安装副本即可预览请求，切换回调后仍能跨项目续查原单，并用 `$svc.queryExecutions` 查到原任务和结果。三次提交分两轮、每轮只采集一次。
