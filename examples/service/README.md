# 两个项目共用一次提交

排序项目提交请求，`reader/` 只查结果。服务调用[本机程序](rank/sample.mjs)生成两条候选数据。先验证两个项目拿到同一结果，再[换排序策略](#换排序策略复用采集结果)，看服务何时重新采集。

## 准备文件

从**同版完整发行版**复制以下两个目录到空工作目录，保留相对路径。用源码入口试跑时也要取构建后的这两个目录，随版清单中的 `svc` 已指向构建出的客户端。

- `examples/service/`：[排序项目](jr.yaml)、[服务配置](service.yaml)、[采集与选择动作](rank/actions.mjs)、[策略](policy.mjs)和[查询项目](reader/jr.yaml)。
- `plugins/just-run/service/`：两个项目共用的[客户端清单](../../plugins/service/jr.yaml)和配套模块。

在两个终端[准备 `global-jr`](../../docs/composition/tools.md#运行-jr)，都进入副本的 `examples/service/`。只用受信文件，确认 `service.yaml` 的 `listen` 指向空闲回环端口。
本例未设认证，能直连端口的进程都能控制批次和关停服务，**仅限受信单用户环境**。

## 提交和续查

1. 终端一运行 `global-jr serve service.yaml`。看到 `started: true` 后记录 `instance`，保持前台运行。若端口占用或 `started: false`，在副本中换端口，不向原端口提交或发送关停命令。
2. 终端二运行 `global-jr service health --config service.yaml --connect-only`。核对 `instance` 与终端一相同后，再执行下面的命令。

先查提交动作，预览[请求](request.yaml)。本地预览只检查外层 `svc.request` 和输入，内层 `$choose` 由服务执行。

本例用 `wait: true` 等到批次不再排队或运行。只想先取接管回执时，在首次提交前去掉 `request.yaml` 中的这一行。

```sh
global-jr show request --from svc --in .
global-jr preview request.yaml
global-jr run request.yaml
```

用[查询请求](reader/query.yaml)查原号 `sample-1`。**提交中断也先查原号**，按[回执和身份](../../plugins/service/docs/requests/batches.md#根据回执继续)判断，勿换号重投。

```sh
cd reader
global-jr show query --from svc --in .
global-jr run query.yaml
cd ..
```

两次 `run` 返回数组的首项 `result` 都是批次回执。核对两份回执的 `id` 都是 `sample-1`、`submissionId` 相同。

`reader/` 等待原单，查询回执的 `items[0].status` 应为 `done`，`items[0].result` 为 `A`（最稳定）。若提交时也等待，结果应相同。此时 `samples.log` 只有一行 `1`。

## 换排序策略，复用采集结果

在 `examples/service/` 把 `request.yaml` 另存为 `next.yaml`，确保设了 `wait: true`。按表依次修改 `next.yaml`，每次运行 `global-jr run next.yaml`。

| 新工作 | `items[0].result` | `samples.log` 中的采集轮次 |
| --- | --- | --- |
| 把外层 `id` 改为 `sample-2`，把 `by` 的回调从 `$stable` 换为 `$fast` | 按速度选出 `B` | 仍只有一行 `1` |
| 沿用 `$fast`，把 `id` 改为 `sample-3`、`round` 改为 `2` | 仍是 `B` | 追加一行 `2` |

新提交号表示新工作；本例的[采集动作](rank/actions.mjs)用 `round` 作[查重键](../../plugins/actions/docs/binding.md#调用位置与查重键)，所以换策略不必重新采集。

若第二次提交中断，在服务目录用 `global-jr batch status --config service.yaml sample-2` 查原号。第三次中断则改查 `sample-3`。

进入 `reader/` 重跑 `global-jr run query.yaml`，原号 `sample-1` 的结果仍是 `A`。

## 关停服务

回到 `examples/service/`，再次探活核对 `instance`。只对自己启动且已用完的实例执行 `global-jr service shutdown --config service.yaml`，确认 `closed: true`。

从头试验时用新副本。要在自己的项目中提交和查询，见[客户端动作的输入和回执](../../plugins/service/docs/requests/actions.md#客户端动作的输入和回执)。
