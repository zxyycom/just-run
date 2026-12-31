# 管理服务

用[管理员身份](instances.md#区分访问身份)检查服务，再根据 `inspect` 的结果选择操作。改序和激活批次影响已提交的工作，切换动作绑定只影响新提交。清理和关停见[服务收尾](#清理记录和关停服务)。

## 检查目标服务

先核对[目标和凭据](../requests/batches.md#准备与连接)。例如，检查[本机计数服务](../../examples/count.md)时，先确认 `instance` 符合预期且 `admin: true`，再查状态。`--connect-only` 只连接已启动的服务。

```powershell
global-jr service health --config .local/service.yaml --connect-only
global-jr service manage --config .local/service.yaml inspect --connect-only
```

按操作核对能力；查询失败、缺字段或值不符时停止。`health.version` 只表示 HTTP 协议版本。

- 管理[队列](queue.md)、核准[待激活提交](../requests/batches.md#待激活)或确认支持接管身份：`health` 和 `inspect` 顶层均须有 `queueVersion: 2`。激活时用 [`hold`](queue.md#指定解除条件) 还须有 `health.executionControl: 1`。
- 普通用户[按执行查询和控制](../requests/executions.md#从提交回执选目标)：只需在 `health` 核对执行控制能力。
- [续读批次事件](../requests/batches.md#续读批次事件)：核对 `health.batchEvents: 1`。普通用户也可以读取。

| `inspect` 返回什么 | 下一步 |
| --- | --- |
| `plugins`、`attachments` | 核对动作的 `active`（新提交选用）和 `available`（已加载），按接入名、修订和动作列表[选择换版方式](#激活项目动作) |
| `subscriptions`、`triggers` | 查动态订阅名、规则进度和 `lastId`，据此[查看触发结果或暂停规则](events.md#控制规则和批次) |
| `limits`、`usage`、`pausedLimits`、`items` | [查额度和等待](limits.md#查额度和等待)，区分调度记录和批次回执。业务留在外部进程时用 [`lease`](limits.md#在外部进程执行只申请共享额度) |
| `queue.revision`、`queue.entries` | 按本次修订和申请的尝试顺序[调整队列或激活批次](queue.md) |
| `faults` | [按依赖核对停发原因](recovery.md#按依赖停发与恢复)，排除故障后用 `restore-fault` 恢复 |

管理操作可用 [`service manage` 传入对象](instances.md#管理输入和受限上报)，也可用 `POST /manage/<操作>` 发送同一对象（`Content-Type: application/json`）。

[源码客户端](../../client.ts)和[进程内宿主](../../host/host.ts)分别调用 `client.manage(操作, 对象)` 和 `host.manage(操作, 对象)`。`inspect` 传 `{}`，CLI 可省略。

## 激活项目动作

安装、更新依赖或修改锁文件不会自动切换已配置的服务动作。换版前先确认原动作由谁开放。一个服务可以同时使用以下两种来源：

| 绑定来源 | 如何开放和换版 | 如何停用 |
| --- | --- | --- |
| 项目声明服务入口，`attachments` 中有对应接入 | 用 [`preview-attach` 和 `attach`](attachments.md#选择实现与换版) 核准修订；受信源码自动重载须显式授权 `dev: true` | [`detach`](attachments.md#退出接入) 移除接入 |
| 部署方逐个配置动作 | 新建状态用 `init.plugins`，已有状态从服务启动时读取的顶层 `catalog` 选候选，用 [`register`](#切换新提交的绑定) 切换 | `unload` 停用新提交的绑定，保留旧调用所需的版本 |

切换只影响新工作。原批次和已登记待办各自保留当时的绑定及可见范围，包括调用时才在回调实参中出现的动作。共享调用接续时沿用发起方的绑定与额度策略，不借用其他等待者的权限。备份两种来源时要[分别保存原件](recovery.md#保存和恢复)。

### 在服务配置中选动作

**项目声明依赖，服务选择开放哪些动作**。例如[排序示例](../../../../examples/service/README.md)的[使用方](../../../../examples/service/jr.yaml)给排序项目取名 `rank`。[服务配置](../../../../examples/service/service.yaml)把它的公开动作绑定为 `$choose`：

```yaml
init:
  plugins:
    choose: {manifest: ./jr.yaml, alias: rank, action: choose}
```

`init.plugins` 和 `catalog` 中的 `manifest` 都相对服务配置目录指向**使用方清单**。`alias` 是其中的依赖别名，`action` 是提供方的公开动作名。旧配置见[迁移服务清单路径](recovery.md#迁移服务清单路径)。

组合请求里的依赖由声明组合的项目解析，不自动对客户端开放。客户端从请求中选择的槽位动作和回调须另行启用，如示例中的 `candidates`、`stable` 和 `fast`。

| 动作来源 | 如何选定实现 |
| --- | --- |
| [源码目录](../../../../docs/composition/exports.md#从另一份清单调用动作) | 使用方引用提供方清单。联调可以同版重载，无需发布 |
| [已安装的直接包](../../../../docs/composition/exports.md#包依赖与默认动作) | 使用方声明 `{package: 包名}`，按 pnpm 实际安装结果加载。服务绑定不填 `version` |
| [JR 发行项目](../../../install/docs/releases.md#安装与选版) | 首次初始化默认按使用方 `jr.lock` 选版。运行中用 `catalog` 注册时写明已安装的精确 `version` |
| [直接模块](../../examples/count.md) | 不经过项目别名。用 `catalog` 注册时须给模块指定 `version`，修改入口或绑定描述要换版本 |

托管源码或直接包时，使用项目内的 JS/TS 模块或 YAML 组合。导入路径用字面量，运行时读取的交付文件列入 [`resources` 路径数组](../../../build/docs/resources.md#随项目交付资源)，例如[采集程序](../../../../examples/service/rank/jr.yaml)。映射或生成的资源先在作者端打包。

激活时固定所选实现、组合请求、依赖和声明资源，不冻结外部实时业务数据。动作的 `uses` 还须对应服务共享额度。

## 切换新提交的绑定

`register` 的 `name` 是服务动作名，`alias` 是 `catalog` 中的候选名。若需新增候选，先按[保存和恢复](recovery.md#保存和恢复)安排停机，再修改配置并重启。修改 `init.plugins` 不会覆盖已有状态。

例如，[双版本示例](../../../../examples/project-versions.md#只更新本机命令)在 `app/jr.yaml` 中把发行版 `stamp` 绑定为 `marker`。假设服务配置也在 `app/`，已将其 `mark` 动作开放为 `stamp`。要切换到已安装的 `2.0.0`，在服务配置中准备以下候选：

```yaml
catalog:
  next: {manifest: ./jr.yaml, alias: marker, action: mark, version: '2.0.0'}
```

这里 `catalog.next.alias` 选依赖 `marker`，下面 `register` 的 `alias` 选候选 `next`。在 `app/` 确认 `service.yaml` 指向目标服务，已保留旧单所需的制品，再执行：

```powershell
@{name='stamp'; alias='next'} | ConvertTo-Json | global-jr service manage --config service.yaml register --file -
global-jr service manage --config service.yaml inspect
```

在 `plugins` 中核对 `stamp` 的版本、`active` 和 `available`。候选加载失败时保留原绑定。

只需停用该配置动作时，给 `unload` 传 `{"name":"stamp"}`。动态接入的动作由原接入管理，服务拒绝用 `register` 或 `unload` 改动。

### 试跑同版重载

按[排序示例](../../../../examples/service/README.md)从完整发行版复制两个目录到受信的单用户环境。进入新副本的 `examples/service/`，选空闲回环端口。启动前保留 `service.yaml` 的全部 `init.plugins`，另加顶层候选：

```yaml
catalog:
  next: {manifest: ./jr.yaml, alias: rank, action: choose}
```

运行 `global-jr serve service.yaml`，确认 `started: true`。另一终端在同目录执行 `global-jr run request.yaml`，核对 `sample-1` 的结果为 `A`。

保留原件，在副本的 `rank/actions.mjs` 中将 `choose` 的返回语句改为 `return "test";`。管理员在第二个终端执行：

```powershell
@{name='choose'; alias='next'} | ConvertTo-Json | global-jr service manage --config service.yaml register --file -
global-jr service manage --config service.yaml inspect
```

成功后查 `plugins` 中 `choose` 的 `active` 和 `available`。同一模块的其他动作不变。

将 `request.yaml` 另存为 `next.yaml`，只把 `id` 改成 `sample-2`。运行 `global-jr run next.yaml`，首项 `result.items[0].result` 应为 `test`。

用 `global-jr batch status --config service.yaml sample-1` 查原号，`items[0].result` 仍为 `A`。

最后用 `global-jr service shutdown --config service.yaml` 关闭自己启动的示例服务。

## 清理记录和关停服务

**清理批次**。先核对[控制和重跑回执](../requests/executions.md#丢失回包和清理)，清理可能使操作号无法续查。确认整批已结算、插队已回接且本批发起的调用不再被其他批次引用后，运行 `global-jr batch cleanup --config service.yaml trial`，核对返回 `removed: true`。

清理会移除本批的额度池和提交查重记录，保留共享池，外置文件另管。[批次事件](../requests/batches.md#续读批次事件)中的提交号和接管身份保留至轮转。
此后复用提交号按新批次接管，[`submissionId` 会变](../requests/batches.md#根据回执继续)，可另设[批内上限](../../../dsl/docs/requests.md#调度)，也可能再次外发。

**关停服务**。`global-jr service shutdown --config service.yaml` 停止触发，等待收尾和保存状态后关闭服务。只关闭有权关停且已确认无人使用的实例；关停不接受 `--start`，也不代表已取消上游任务。[具名实例的按需启动授权](instances.md#选择与启停)单独管理。
