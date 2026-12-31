# 验证托管服务

[文档导航](../document-navigation.md) · [复跑入口](strategy.md#维护与复跑) · [隔离与证据](strategy.md#隔离与证据)

从 JR 根目录运行，使用独占临时目录。先用[进程内测试](#选择源码检查)定位宿主行为。验证 CLI、实例或跨进程通信时准备回环端口；验收构建结果时[传入制品](#用制品复跑)。

## 选择源码检查

宿主与客户端一起补验用 `bun run gate --scope hosting --scope service`，单独复跑例如 `node --test tests/hosting/faults.test.ts`。

| 要查什么 | 进程内观察点 |
| --- | --- |
| 故障与接续 | [跨批计数、停发状态持久化与恢复写入失败](../../tests/hosting/faults.test.ts) · [保存、版本切换与原单接续](../../tests/hosting/host.test.ts) · [额度与快照故障](scheduling.md#验证保存和恢复) |
| 绑定与依赖 | [同版重载、授权与隔离](../../tests/hosting/host-bindings.test.ts) · [可选 peer 缺席、CommonJS 目录 `main` 与包元数据冻结](../../tests/hosting/host-dependencies.test.ts) |
| 动态接入 | [预览、授权、开发重载与退出](../../tests/hosting/attachments.test.ts) · [归档与接续](#区分两条恢复路径) |
| 触发与时间 | [宿主触发](../../tests/hosting/host-triggers.test.ts) · [`node --test tests/service/events.test.ts`](../../tests/service/events.test.ts) 核对 `createEvents` 事件回调、退订与可控时钟 |

在 Windows 上，`host-bindings`、`host-dependencies` 和 `attachment-archive` 需要在临时目录中创建目录联接。

### 续读批次事件

- **宿主保存与恢复**：[`node --test tests/hosting/batch-events.test.ts`](../../tests/hosting/batch-events.test.ts)。模拟增量或检查点发布前后报错，重开后同号重提，接管、结算与外发应各一次。
  保留窗口前一条的游标仍能续读；更早的游标、旧分支独有的游标或上界应报 410。
- **回环客户端**：[`node --test tests/service/batch-events.test.ts`](../../tests/service/batch-events.test.ts)。两个读者独立补读：列表前后都只有 A，仍能读到 B 的 `removed`；清理后同号重交应换 `submissionId`。
  一删一增后列表总数不变，带旧基线 `at` 翻页应报 409，按[重建现状](../../plugins/service/docs/requests/batches.md#首次核对或重建现状)复核。

### CLI 与客户端

运行 [`node tests/service/service.integration.ts`](../../tests/service/service.integration.ts) 对照 CLI 和服务回执：

- **连接与提交**：端口冲突、只连接、并发按需启动、同号冲突、暂停恢复与切版。
- [批次事件](../../plugins/service/docs/requests/batches.md#从已处理的位置继续)：换空状态后，`batch events` 用原游标应报 410 并提示重新取尾。恢复原状态后，用 `--until` 续读到原上界，重放激活不新增事件。
- [按执行号控制](../../plugins/service/docs/requests/executions.md)：多选暂停后单项恢复，按原操作号能查到两项当前状态；缺少 `executionControl: 1` 时不发控制请求。
- [改序和激活](../../plugins/service/docs/operations/queue.md)：对照 `--held` 和 `submitHeld`，核对 `queueVersion: 2`、普通用户改序或激活报 403、重用旧修订报 409。重启后 `resume` 不放行，按原身份激活并重放只执行一次。

激活时还要改序和暂停旧项，按[两批计数示例](../../plugins/service/docs/operations/queue.md#试跑改序和等待)手动核对两批回执和队列。进程内占用、重启与回接见[插队场景](scheduling.md#验证插队与回接)。

运行 [`node tests/service/service-client.integration.ts`](../../tests/service/service-client.integration.ts) 从两个使用方查原单，区分中止等待、取消与受理不明。其他语言见[客户端验证](runtime.md#跨语言续查)。

- **重跑**：回包丢失后续查和同号重放都拿到同一新执行，按指定顺序查到新旧执行。
- **提交与激活**：普通提交收到待激活回执时按受理不明处理；激活请求发出后改写参数，仍按发送时的 `submissionId` 核对回执。

### 实例与接入

| 命令 | 观察点 |
| --- | --- |
| [`node tests/hosting/instances.integration.ts`](../../tests/hosting/instances.integration.ts) | 空实例、身份和受限上报；自动退出见[按需启动与安全闲退](#按需启动与安全闲退) |
| [`node tests/service/events.integration.ts`](../../tests/service/events.integration.ts) | 持久订阅、受限上报与只读采样 |
| [`node tests/distribution/attachment-delivery.integration.ts`](../../tests/distribution/attachment-delivery.integration.ts) | 临时打包、本地发布并安装，移开作者目录后核对入口、规则与随包程序。需离线 pnpm 11.9.0、Bun 和 tar |

## 按需启动与安全闲退

运行 [`node tests/hosting/idle.integration.ts`](../../tests/hosting/idle.integration.ts)。脚本分两段，传入 CLI 文件只改变第二段安装的宿主程序：

1. **进程内源码**：直接调用源码 `serve`，用测试时钟和真实回环、检查点、实例锁检查借用与交接、暂停、订阅、上传、外部额度保活、健康检查不续期和到期重启去重。检查点失败时，端点和锁保留，迟到提交得到 503 和 `rejected`。
2. **临时安装的子进程**：[安装夹具](../../tests/support/idle-fixture.ts)默认写入加载源码服务的入口；指定文件时改为安装其副本。两种方式都用源码客户端检查两轮按需启动与自动退出、实例身份变化、手动启动时保持常驻，以及保存接续身份后异常退出、重启只查原单。启动标记 `launches` 的次数只在默认入口下断言。

## 区分两条恢复路径

- [配置绑定](../../plugins/service/docs/operations/management.md#切换新提交的绑定)：[`node --test tests/hosting/project-host.test.ts`](../../tests/hosting/project-host.test.ts) 自建两版测试动作。
  - 更新锁后，`job` 仍使用 `1.0.0`；管理员按 `catalog.next` 注册后，新提交切到 `2.0.0`。
  - 换入与新锁摘要相符的另一份 `1.0.0` 后重启，旧绑定显示 `available: false`，中断项为 `unconfirmed`。
  - 补齐原件再重启，核对批次 `old` 中的动作只启动一次、按 `job-1` 接续一次。
- [动态接入](../../plugins/service/docs/operations/recovery.md#保存和恢复)：[`node --test tests/hosting/attachment-archive.test.ts`](../../tests/hosting/attachment-archive.test.ts) 当前归档缺件时不能回退到安装目录。移开安装目录后，旧授权缺失或归档换件时旧单仍为 `unconfirmed`；补齐原件后只续查一次。

## 用制品复跑

已有默认构建时，运行 `node tests/service/service.integration.ts dist/just-run.min.mjs` 复验 [CLI 场景](#cli-与客户端)。脚本用制品启动服务，仍用源码客户端对照。

要复跑第二轮，按[保留第二轮制品](../development/build.md#保留第二轮制品)准备 `$cli` 和 `$second`。`tests/distribution/build.integration.ts` 退出时会清理临时产物。

在同一 PowerShell 会话的 JR 根目录逐条选用。下列脚本接收 **CLI 文件**，前两条检查[本地与跨进程准入](scheduling.md#选择准入场景)。最后一条另需离线 pnpm 11.9.0、Bun 和 tar。

```powershell
node tests/service/entrypoints.integration.ts $cli
node tests/service/entrypoints-service.integration.ts $cli
node tests/service/service.integration.ts $cli
node tests/hosting/idle.integration.ts $cli
node tests/hosting/instances.integration.ts $cli
node tests/distribution/attachment-delivery.integration.ts $cli
```

以下脚本接收**完整构建目录**。`events.integration.ts` 使用随附插件与 CLI；`clients.integration.ts` 使用随附文档和客户端，需先备齐[跨语言工具链](runtime.md#跨语言续查)。首装已在第二轮演练中执行过时可跳过 `bootstrap.integration.ts`。

```powershell
node tests/service/events.integration.ts $second
node tests/service/clients.integration.ts $second
node tests/distribution/bootstrap.integration.ts $second
node tests/distribution/delivery.integration.ts $second
node tests/distribution/service-delivery.integration.ts $second
```

- [托管交付](../../tests/distribution/delivery.integration.ts)用构建目录里的 `just-run.min.mjs` 启动回环服务，核对附件授权和补传、中断后按原单接续而不重发、[按摘要取件](../../plugins/service/docs/requests/files.md#按摘要取件)的内容与原件一致。
- [安装版服务动作](../../tests/distribution/service-delivery.integration.ts)会在临时目录发布和安装。核对仅凭安装副本即可预览请求，切换回调后仍能跨项目续查原单，并用 `$svc.queryExecutions` 查到原任务和结果。三次提交分两轮、每轮只采集一次。
