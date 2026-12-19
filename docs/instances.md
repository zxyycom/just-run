# 本机共享实例

用[全局入口](installation.md#运行-jr)创建、连接和关闭本机服务。已有默认实例时，先用 `global-jr service health --connect-only` 检查，不会拉起服务。需要运行哪个项目、开放哪些动作，在[接入项目](attachments.md)时另选。

## 第一次启动

在同一用户、同一个受保护的 `JR_HOME` 下操作。选择空闲回环端口。以下示例创建 `default` 并授权按需启动；若只允许显式启动，省略 `--auto-start`，在首次查询前执行 `global-jr service start`。

先按[安装说明](installation.md#运行-jr)在这个环境**启用**导出 `global-jr` 的 `just-run` 发行版。仅有 PATH 链接、项目自带的 JR 或下载缓存都不够。用 `global-jr project info just-run` 核对全局依赖（改过别名时填实际别名）。启动器按 `JR_HOME/jr.yaml` 和 `jr.lock` 选择已启用的制品并校验摘要。缺件、来源冲突或运行时不兼容时，按报错中的配置路径核对安装；不会借用当前目录的副本、自动下载或改锁。

若待接入的动作声明了 `uses`，或规则监测共享额度，先在 `configure` 返回的配置文件里设置对应的 `init.limits`（如 `init: {limits: {cpu: 2}}`），再首次启动。[已有状态](hosting.md#保存和恢复)不会重新读取 `init`，`set-limit` 只能调整已有额度。

```powershell
# 部署方只做一次；不覆盖已有配置，也不启动服务
global-jr service configure --listen 127.0.0.1:7310 --auto-start
# 在项目 A，首次连接被拒才启动
global-jr service health
# 在项目 B，确认 instance 与上一次相同、admin 为 true
global-jr service health --connect-only
global-jr service manage inspect
```

记下 `configure` 返回的配置路径 `config`。`default` 是稳定的实例名，`health` 返回的 `instance` 是本次进程的身份。两个项目复用同一进程和额度池，调用方仍在自己的目录解释命令和输入。核对本机管理员返回的 `host.name`、`host.entry`、`host.version` 和 `host.pid`；重启后重新探活并核对新 `instance`。旧版 v1 或自行前台启动的进程可没有 `host`，能连接不代表它已换到新版。空实例的 `inspect` 中 `plugins` 和 `attachments` 都是空数组。

要[试跑余额提醒](attachments.md#试跑余额提醒)，保持服务运行。客户端退出不会停止服务。试用结束且确认没有其他使用者后才关停：

```powershell
global-jr service shutdown
global-jr service health --connect-only
```

`shutdown` 返回 `closed: true`。第二条应报告连接被拒。停机不撤销按需启动授权；要撤销，在停机后把配置里的 `autoStart` 改为 `false`。

## 显式开启空闲退出

`autoStart` 仅授权唤醒。默认不闲退。新建实例可同时指定两个选项，下面的 60 秒只是示例：

```powershell
global-jr service configure demo --listen 127.0.0.1:7312 --auto-start --idle-timeout-ms 60000
global-jr service health --instance demo
global-jr service health --instance demo --connect-only
```

已有实例在停机后保留原配置、密钥和状态，设置顶层 `autoStart: true` 和 `idleTimeoutMs: 60000`（整数毫秒，1–2147483647）。移除后一个字段恢复常驻。需使用支持闲退的全局制品。按需新启动的进程才采用该时长；`serve`、`service start`、显式 `--start` 新建的进程常驻，复用在线实例不会改变其策略。短于首次鉴权、准备输入或连续命令间隔的阈值可能导致频繁重连。

本机管理员用 `health --connect-only` 读 `idle.timeoutMs`、`idle.idleMs` 和 `idle.blockers`；未启用时没有 `idle`。健康探测不续期；管理查询、批次请求和文件传输是业务。每次解除最后一项阻塞后，才从零开始计算连续空闲时间：

- `request`、`transfer`：含请求体、响应发送和断连后的处理；`control`、`checkpoint`：控制队列与状态写入。
- `work`、`queued`、`running`、`paused`、`unconfirmed`：在途任务、暂停待办或原调用未核清。用 `batch status <原号>` 和 `service manage inspect` 核对。`usage`、`external-lease` 包括未归还额度或外部排队申请；[外部额度](hosting.md)要按原申请号交接。
- `subscription`、`watch`、`listener`：进程内规则、待办、开发监听或宿主订阅。暂停规则仍保留监听责任；确定无需运行后由管理员禁用、取消订阅或移除接入。仅有已结算回执不阻止退出。
- `borrow`、`memory`：装配方通过 `serve` 返回的 `hold` 登记借用或内存引用，实际归还或完成交接后调用返回的释放函数。未登记的进程外活动无法自动判断。

到期后拒收新业务，写完整检查点、释放插件副本和状态锁，再关闭监听。交接中 `idle.reason` 为 `idle`，成功写入 `idle-exit` 事件。若见 `checkpoint-failed`、`release-failed` 或 `reason: failed`，保持原实例，按[保存与恢复](hosting.md#保存和恢复)核对状态和日志；处理故障后再显式关停、重启并查原号。不要强行绕过锁。

收到明确的“未受理，请重新连接”时，重新选择原实例，沿用原提交号和原内容。若发送后断流、超时或受理不明，先用 `global-jr batch status <原号>` 查询；旧客户端连接绑定旧进程身份，重启后需重新建立连接。不要换号重投。普通请求的客户端超时为 15 秒，文件传输为 600 秒，启动就绪等待为 30 秒；这些上限与闲退阈值各自独立。

## 选择与启停

- 用 `global-jr service configure lab --listen 127.0.0.1:7311` 新建另一实例，`global-jr service start --instance lab` 显式后台启动，`global-jr service shutdown --instance lab` 只关它。`--instance` 填配置名（如 `lab`），不是探活返回的进程身份。找不到指定目标时不回退到其他实例。
- 环境目录默认为 `~/.jr`。设置 `JR_HOME` 时用本机绝对路径。具名实例只从 `JR_HOME/instances/<名称>/service.yaml` 读取。名称用小写字母开头，可带数字、短横线、下划线，最多 64 位，避开设备名。确保环境目录只有当前用户可写，Windows 请核对目录 ACL；不要放在项目版本控制下。
- 配置含 `listen`、相对状态路径 `state`、`autoStart` 和 `auth.local: true`。同目录下的 `admin.key` 是本机密钥，不要展示、提交或复制给上报方。保留整个目录以复用已有状态。不要让不同服务共享状态目录。发现或校验失败时核对目录权限、配置、端口占用和原服务，不要删除状态重新提交。
- 按配置前台运行用 `global-jr serve <配置路径>`，后台启动用 `global-jr service start --config <配置路径>`。连接时显式指定 `--config` 或 `--connect` 的行为见[连接选项](hosting.md#准备与连接)。
- 按需启动仅限已授权的本机目标且连接被拒。认证失败、超时、身份不符或权限不足时停止，不另起服务。JR 的本地执行与帮助不要求服务；`preview-attach`、管理输入中的 `dryRun: true` 和 `shutdown` 只连接。排查现状时给 `health`、`manage inspect` 等加 `--connect-only`。
- 本机认证核对监听端对地址、状态路径和本次进程身份的证明。显式地址不使用本机密钥，先确认目标可信。`request`、`query` 和事件客户端动作只连已有服务；受保护的服务须为它们配置相应的令牌身份。

## 管理输入和受限上报

`service manage <动作>` 不带参数时传空对象。任选内联 JSON 对象、`--file 参数.yaml`、`--file 参数.json` 或 `--file -`（标准输入）。文件相对调用目录读取；内容按原值发送，不在客户端执行或展开。用 Windows 启动器时优先传文件，避免内联双引号被重新解释。

例如，将 `project: D:/lab/alpha/jr.yaml` 保存为 `target.yaml`，把路径换成服务可读的受信清单。用 `global-jr service manage preview-attach --file target.yaml` [预览并核对接入范围](attachments.md#选择实现与换版)。文件名相对调用目录，文件里的 `project` 相对服务配置目录。

为[监测示例](attachments.md#试跑余额提醒)单独授权上报时，部署方在停机后扩展实例配置的 `auth`。启动服务前注入环境变量 `JR_REPORT`。各身份使用不同值，配置中只写变量名。上报方只取得自己的令牌，不授予实例目录访问权。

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

返回 `{"dryRun":true}` 时没有推进序号或派发任务。正式上报时去掉 `dryRun`，使用递增序号。`accepted: true` 表示已处理上报，不保证产生新批次。受限身份只能看健康状态、上报指定来源和对象，不能查询批次、管理项目或关闭服务。

用 `auth.tokenEnv` 和 `auth.adminTokenEnv` 区分普通和管理员凭据。`preview-attach`、`attach`、`detach`、`subscribe` 和 `unsubscribe` 需要管理权。未配置 `auth` 的服务默认拒绝这五项，即使 `health` 显示 `admin: true`。优先启用认证；仅当所有本机直连者都获准加载代码时，才考虑显式设置顶层 `allowAttach: true`。
