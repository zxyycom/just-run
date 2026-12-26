# 在本机试跑计数服务

用一份配置和一个计数模块在前台启动服务，先[提交两项计数](#提交两项计数)，也可[提交有前置关系的任务](#一次提交有前置关系的任务)。用 `--config` 连接，无需创建具名实例。

**仅限受信单用户环境**。示例未设 `auth`，所有能直连端口的进程都能控制批次和关停服务。[项目接入和动态订阅默认禁用](../docs/operations/instances.md#区分访问身份)。要试项目接入，另建[有本机认证的实例](../docs/operations/instances.md#第一次启动)。

## 准备文件

1. 在两个终端[准备 `global-jr`](../../../docs/composition/tools.md#运行-jr)，进入同一空工作目录。运行 `global-jr check`，从 `readme` 所在目录取文件。缺少该字段或文件时，取同版完整资料。
2. 复制 [`examples/batch.yaml`](../../../examples/batch.yaml) 和 [`examples/plugins/count.mjs`](../../../examples/plugins/count.mjs)，保留相对路径。只试[同批前置](#一次提交有前置关系的任务)时，可直接沿用[离线预览](../../execution/docs/scheduling.md#离线预览计数示例)的工作目录和计数模块。
3. 选空闲回环端口，在工作目录新建 `.local/service.yaml`。`state`、`log` 和 `module` 都相对配置文件解析。只用受信模块和新的状态文件。

```yaml
listen: '127.0.0.1:7310'
state: jobs.json
log: access.log
init:
  limits: {cpu: 2}
  plugins:
    count: {module: ../examples/plugins/count.mjs, version: '1', uses: {cpu: 1}}
```

## 启动并核对进程

1. 终端一运行 `global-jr serve .local/service.yaml`。只有看到 `started: true` 才继续，记录 `instance` 并保持前台运行。
   若端口占用或 `started: false`，换空闲端口重试，不向原端口提交或发送关停命令。
2. 终端二运行 `global-jr service health --config .local/service.yaml --connect-only`，核对 `instance` 与终端一相同。后续操作都在终端二的工作目录执行。

固定提交号只用于一次试跑。提交中断或回执异常时，先在原服务用 `batch status` [查原号](../docs/requests/batches.md#根据回执继续)，勿换号重投。另做新一轮时，先记录新号并替换对应命令中的提交号。

## 提交两项计数

请求文件相对工作目录读取。`submit` 返回 `id: "trial"` 表示服务已接管。保存回执，用 `wait` 等待，或稍后用 `status` 查原单。

```sh
global-jr batch submit --config .local/service.yaml --id trial examples/batch.yaml
global-jr batch wait --config .local/service.yaml trial
global-jr batch status --config .local/service.yaml trial
```

按 `items[].id` 核对：`first` 和 `second` 都应为 `done`，`result` 分别为 `5` 和 `6`。

可以继续试[用动作提交和查询](../docs/requests/actions.md)或[改序与插队](../docs/operations/queue.md#试跑改序和等待)。全部试完后[关停自己的服务](#关停服务)。

## 一次提交有前置关系的任务

在同一工作目录[保存并预览 `relations.yaml`](../../execution/docs/scheduling.md#离线预览计数示例)，确认[计数服务已启动且身份相符](#启动并核对进程)。本地预览核对关系，实际执行时把整份计划提交给服务。

```sh
global-jr batch submit --config .local/service.yaml --id plan-1 relations.yaml
global-jr batch wait --config .local/service.yaml plan-1
```

收到 `id: "plan-1"` 后，提交方即可退出，保持服务运行。稍后可在原目录单独执行第二条命令。

按 `items[].id` 查结果：正常完成时五项均为 `done`，`prepare`、`first`、`second`、`cleanup`、`next` 的 `result` 依次为 `2`、`5`、`6`、`3`、`4`。

同一计划中，若 `prepare` 成功而 `first` 失败，`next` 会立即[被阻断](../docs/requests/batches.md#前置项尚未结束或已失败)。`second` 仍可继续；等两项工作都结束，`cleanup` 仍可执行。若失败的是 `prepare`，`cleanup` 也会被阻断。

### 核对重跑范围

在 `plan-1` 结算后，确认[允许再次执行](../docs/requests/batches.md#暂停停止和重跑)再选一行试跑。成功时按返回的新提交号查结果，原回执不变。

| 重跑范围 | 命令 | 结果 |
| --- | --- | --- |
| 整批 | `global-jr batch rerun --config .local/service.yaml plan-1` | 新批次保留原关系 |
| 有前置的单项 | `global-jr batch rerun --config .local/service.yaml plan-1 cleanup` | 拒绝并列出前置项，即使它们都已成功 |
| 无前置的单项 | `global-jr batch rerun --config .local/service.yaml plan-1 prepare` | 新批次只含 `prepare`，不带原关系 |

## 关停服务

1. 在工作目录再次运行 `global-jr service health --config .local/service.yaml --connect-only`，核对 `instance` 与启动时相同。
2. 只对自己启动且已用完的实例执行 `global-jr service shutdown --config .local/service.yaml`，确认返回 `closed: true`。
