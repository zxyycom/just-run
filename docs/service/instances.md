# 本机共享实例

用[全局入口](../installation/start.md#运行-jr)创建、连接和关闭本机服务。已有默认实例时，先用 `global-jr service health --connect-only` 检查，不会拉起服务。需要运行哪个项目、开放哪些动作，在[接入项目](attachments.md)时另选。

部署方负责[选择与启停](#选择与启停)、[分配身份](#区分访问身份)和[空闲退出](#显式开启空闲退出)。有现成服务时，普通用户按[连接选项](../hosting/batches.md#准备与连接)提交和查询，上报方按[受限权限](#管理输入和受限上报)发送观测值或事件。

**已有实例升级前**，先[核对状态兼容性](../hosting/recovery.md#升级和回退)。具名实例下次启动会使用该 `JR_HOME` 启用的全局 JR。状态不兼容时须先在原版排空并备份。

## 第一次启动

在同一用户、同一个受保护的 `JR_HOME` 下操作。选择空闲回环端口。以下示例创建 `default` 并授权按需启动；若只允许显式启动，省略 `--auto-start`，在首次查询前执行 `global-jr service start`。

**先核对启动来源**：用 `global-jr project info just-run` 查全局依赖（改过别名时用实际别名）。启动具名实例需要在该 `JR_HOME` [启用 JR 发行版](../installation/commands.md#构建并安装-jr)，且只有这一份 `just-run` 导出 `global-jr`。仅有 PATH 链接、项目副本或下载缓存都不够。

启动器按 `JR_HOME/jr.yaml` 和 `jr.lock` 选定制品并校验摘要。缺件、来源冲突或运行时不兼容时，按报错中的路径核对安装。启动不会借用项目副本、自动下载或改锁。

```powershell
# 部署方只做一次；不覆盖已有配置，也不启动服务
global-jr service configure --listen 127.0.0.1:7310 --auto-start
```

若待接入的动作声明了 `uses`，或规则监测共享额度，先在 `configure` 返回的配置文件里设置对应的 `init.limits`（如 `init: {limits: {cpu: 2}}`），再首次启动。[已有状态](../hosting/recovery.md#保存和恢复)不会重新读取 `init`，[`set-limit`](../hosting/limits.md#调额与暂停分配) 只能调整已有额度。

完成首次配置后，在使用同一 `JR_HOME` 的两个项目中分别核对进程：

```powershell
# 在项目 A，首次连接被拒才启动
global-jr service health
# 在项目 B，确认 instance 与上一次相同、admin 为 true
global-jr service health --connect-only
global-jr service manage inspect
```

**核对两个项目是否共用服务**：保存 `configure` 返回的配置路径 `config`。`default` 是稳定的配置名，`health.instance` 标识本次进程。两个项目看到同一进程时共用它的额度池，仍各自在调用目录解析命令和输入。空实例的 `inspect` 返回空的 `plugins` 和 `attachments` 数组。

本机管理员还可用 `health` 的 `host.name`、`host.entry`、`host.version` 和 `host.pid` 核对实际启动来源。自行前台启动等情况下可能没有 `host`。重启后重新探活，核实新的 `instance`。待激活和改序另查 [`inspect` 的管理能力](../hosting/management.md#检查目标服务)。

要[试跑余额提醒](attachments.md#接入监测项目试跑余额提醒)，保持服务运行。客户端退出不会停止服务。试用结束且确认没有其他使用者后才关停：

```powershell
global-jr service shutdown
global-jr service health --connect-only
```

`shutdown` 返回 `closed: true`。第二条应报告连接被拒。停机不撤销按需启动授权；要撤销，在停机后把配置里的 `autoStart` 改为 `false`。

## 选择与启停

- 用 `global-jr service configure lab --listen 127.0.0.1:7311` 新建另一实例，`global-jr service start --instance lab` 显式后台启动，`global-jr service shutdown --instance lab` 只关它。`--instance` 填配置名（如 `lab`），不是探活返回的进程身份。找不到指定目标时不回退到其他实例。
- 环境目录默认为 `~/.jr`。设置 `JR_HOME` 时用本机绝对路径。具名实例只从 `JR_HOME/instances/<名称>/service.yaml` 读取。名称用小写字母开头，可带数字、短横线、下划线，最多 64 位，避开设备名。确保环境目录只有当前用户可写，Windows 请核对目录 ACL；不要放在项目版本控制下。
- 配置含 `listen`、相对状态路径 `state`、`autoStart` 和 `auth.local: true`。同目录下的 `admin.key` 是本机密钥，不要展示、提交或复制给上报方。保留整个目录以复用已有状态。不要让不同服务共享状态目录。发现或校验失败时核对目录权限、配置、端口占用和原服务，不要删除状态重新提交。
- 按配置前台运行用 `global-jr serve <配置路径>`，后台启动用 `global-jr service start --config <配置路径>`。连接时显式指定 `--config` 或 `--connect` 的行为见[连接选项](../hosting/batches.md#准备与连接)。
- 按需启动仅限已授权的本机目标且连接被拒。认证失败、超时、身份不符或权限不足时停止，不另起服务。JR 的本地执行与帮助不要求服务；`preview-attach`、管理输入中的 `dryRun: true` 和 `shutdown` 只连接。排查现状时给 `health`、`manage inspect` 等加 `--connect-only`。
- 本机认证核对监听端对地址、状态路径和本次进程身份的证明。显式地址不使用本机密钥，先确认目标可信。`request`、`query` 和事件客户端动作只连已有服务；受保护的服务须为它们配置相应的令牌身份。

## 区分访问身份

每个实例只服务同一数据授权范围。[查队列、改序和激活批次](../hosting/queue.md)需要管理权。`health.admin` 只表示是否有管理权限；同为 `false` 的普通用户和受限上报方按实际授权操作。

| 身份 | 如何配置 | 可以做什么 |
| --- | --- | --- |
| 本机管理员 | `auth.local: true` 和受保护的 `admin.key` | 从本机实例或受信配置连接，[管理服务](../hosting/management.md) |
| 令牌管理员 | `auth.adminTokenEnv` | 管理服务、清理记录、启停规则、接入项目和发放额度 |
| 普通用户 | `auth.tokenEnv` | 提交（含[待激活](../hosting/batches.md#待激活)）、查询、暂停、恢复、停止和重跑批次，补传和[下载文件](../hosting/files.md#按摘要取件)。权限不限于自己提交的批次 |
| 受限上报方 | `auth.reporters` | 探活，只向获准的来源和对象上报 `event` 或 `observe`；不能查询批次、管理项目或关闭服务 |

共享服务可在配置顶层设置 `auth: {tokenEnv: JR_USER, adminTokenEnv: JR_ADMIN}`。具名实例保留 `local: true`，把所需字段合并到原 `auth`。服务进程从环境取得不同的值，客户端用 `--token-env JR_USER` 或 `--token-env JR_ADMIN` 选择对应身份，客户端动作使用 `tokenEnv`。配置只写变量名。

`preview-attach`、`attach`、`detach`、`subscribe` 和 `unsubscribe` 需要管理权。未配置 `auth` 的服务默认拒绝这五项，即使 `health` 显示 `admin: true`。优先启用认证；仅当所有本机直连者都获准加载代码时，才考虑显式设置顶层 `allowAttach: true`。

## 管理输入和受限上报

`service manage <动作>` 不带参数时传空对象。任选内联 JSON 对象、`--file 参数.yaml`、`--file 参数.json` 或 `--file -`（标准输入）。文件相对调用目录读取；内容按原值发送，不在客户端执行或展开。用 Windows 启动器时优先传文件，避免内联双引号被重新解释。

例如，将 `project: D:/lab/alpha/jr.yaml` 保存为 `target.yaml`，把路径换成服务可读的受信清单。用 `global-jr service manage preview-attach --file target.yaml` [预览并核对接入范围](attachments.md#选择实现与换版)。文件名相对调用目录，文件里的 `project` 相对服务配置目录。

为[监测示例](attachments.md#接入监测项目试跑余额提醒)单独授权上报时，部署方在停机后扩展实例配置的 `auth`。启动服务前注入环境变量 `JR_REPORT`。各身份使用不同值，配置中只写变量名。上报方只取得自己的令牌，不授予实例目录访问权。

```yaml
auth:
  local: true
  reporters:
    - {tokenEnv: JR_REPORT, source: balance, object: demo}
```

启动实例，由管理员确认 `watch` 已接入。上报方在自己的进程中注入同一份 `JR_REPORT`，将 `{"source":"balance","object":"demo","sequence":2,"value":30,"dryRun":true}` 保存为 `sample.json`，按实际端口任选一行验证权限和规则匹配：

```powershell
global-jr service manage observe --file sample.json --connect 127.0.0.1:7310 --token-env JR_REPORT
Get-Content -Raw sample.json | global-jr service manage observe --file - --connect 127.0.0.1:7310 --token-env JR_REPORT
```

返回 `{"dryRun":true}` 时没有推进序号或派发任务。正式上报时去掉 `dryRun`，使用递增序号。`accepted: true` 表示已处理上报，不保证产生新批次。由管理员对照[触发进度](../hosting/events.md#控制规则和批次)查新提交号。

## 显式开启空闲退出

`--auto-start` 授权按需启动，默认保持常驻。要让新实例连续空闲 60 秒后退出，创建时同时设置两个选项：

```powershell
global-jr service configure demo --listen 127.0.0.1:7312 --auto-start --idle-timeout-ms 60000
global-jr service health --instance demo
global-jr service health --instance demo --connect-only
```

已有实例先停机，保留原配置、密钥和状态，在配置顶层设 `autoStart: true` 和 `idleTimeoutMs: 60000`（整数毫秒，1–2147483647）。移除 `idleTimeoutMs` 恢复常驻。阈值要留足首次鉴权、准备输入和连续调用的时间。

只有按需启动的新进程才使用 `idleTimeoutMs`，全局 JR 版本须支持空闲退出。`serve`、`service start` 或显式 `--start` 新建的进程常驻；复用在线进程沿用原来的策略。

### 查为什么还在运行

本机管理员用 `global-jr service health --instance demo --connect-only` 查看 `idle.timeoutMs`、`idle.idleMs` 和 `idle.blockers`。未启用时没有 `idle`。健康检查不续期；管理查询、批次操作和传输会打断空闲。最后一项阻塞解除后才从零开始计时。仅保留已结算回执不阻止退出。

| `idle.blockers` | 核对事项 |
| --- | --- |
| `request`、`transfer`、`control`、`checkpoint` | 等待请求体读取、响应发送、断连后处理、控制队列或状态写入结束 |
| `work`、`queued`、`running`、`paused`、`unconfirmed` | 按[原号查回执](../hosting/batches.md#根据回执继续)；用 `global-jr service manage --instance demo inspect` 核对暂停和待处理工作 |
| `usage`、`external-lease` | 检查未归还的占用及排队申请；[外部额度](../hosting/limits.md#在外部进程执行只申请共享额度)按原申请号处理 |
| `subscription`、`watch`、`listener` | 检查[规则、待办](../hosting/events.md#控制规则和批次)、开发监听和宿主订阅。暂停规则仍须监听；确认不再需要后由管理员禁用、取消订阅或移除接入 |
| `borrow`、`memory` | 装配方用 `serve` 返回的 `hold` 登记借用或内存引用，实际归还或交接后调用释放函数。宿主无法推断未登记的进程外活动 |

### 退出后接续

到期时 `idle.reason` 为 `idle`。宿主拒收新业务，写完整检查点、释放插件副本和状态锁，记录 `idle-exit` 并关闭监听。重启后旧连接仍绑定旧进程身份，核实原状态和新身份后重新连接。

- **明确未受理且提示重新连接**：连回原实例，沿用原提交号、内容和[提交方式](../hosting/batches.md#提交新批次)。
- **断流、超时或受理不明**：先用 `global-jr batch status --instance demo <原提交号>` [查原单](../hosting/batches.md#根据回执继续)，把 `demo` 换成原实例名，勿换号重投。JR 命令的普通请求超时为 15 秒，文件传输为 600 秒，启动就绪等待为 30 秒，均与空闲阈值无关。
- **出现 `checkpoint-failed`、`release-failed` 或 `reason: failed`**：保留原实例和锁，按[保存与恢复](../hosting/recovery.md#保存和恢复)核对状态和日志。排除故障后再显式关停、重启并查原号。
