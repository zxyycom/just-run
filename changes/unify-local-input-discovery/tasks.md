# Tasks

按[推进顺序](../../docs/records/issue-drafts/261227-review-plugin-responsibilities.md#推进顺序)先核对值与槽位导出，再统一识别并对照两端副作用。

## Readiness

- [x] 0.1 确认 `separate-value-and-action-contracts` 已稳定值和槽位导出。对照核心插件说明、两端包导出和生产依赖，选定轻量共享位置。
- [x] 0.2 沿 `jobRequests.submit`、`checkInputs`、`prepareInputs` 对照下表记录现状，标出待补用例。区分未传基准、显式交接无附件和带调度的候选请求。

## Implementation

- [x] 1.1 隔离请求读取与附件处理，保留 `/invocation`、`/stdin` 的导出、路径基准和唯一流读者。批次命令核准目标，请求不能自行授权。
- [x] 1.2 两端共用来源初筛与槽内分类依据、槽表解码、父子边界和可达位置遍历。删除重复分支，保留错误类型和位置诊断。通用值、DSL 和通用槽位不识别具体来源名。
- [x] 1.3 接回 Remote 的只检查路径和 Service 的普通、待激活提交。保留调度校验差异、整批授权、摘要去重、取消清理和提交错误映射。
- [x] 1.4 按[核心插件说明约定](../../docs/records/decisions/261227-describe-every-core-plugin.md)复核受影响插件。
  核对 `jr.yaml` 的名称和简述，照 README 的前提、真实入口和最小用法复试结果，不为说明增设动作。

## Verification

- [x] 2.1 核对请求文件、调用目录和 `baseDir`。文档和替换后的 JSON 各限 1 MiB，二进制附件可更大；成功、失败和取消后无暂存。

  ```sh
  node --test tests/execution/inputs-invocation.test.ts tests/execution/inputs.test.ts tests/execution/local.test.ts
  ```

  后项缺 `library` 解析器或调度无效时，前项 `eagle` 解析和上传均为零。补齐后同内容只补一次。本地示例的 `eagle` 仍是动作。

- [x] 2.2 在新进程拦截附件摘要与暂存实现，再从 `@just-run/inputs/invocation` 读取请求；改读二进制附件应命中拦截。
  `readInvocation("count", "-")` 不开流，`readInvocation("-")` 只读一次，再用同一 stdin 准备附件须在二次打开前拒绝。
- [x] 2.3 按下表补齐[地址客户端](../../tests/service/remote-client.test.ts)和[加载边界](../../tests/service/client-boundary.test.ts)的回环对照。
  无 Service、执行层和内核，Remote 及 Runtime 地址入口仍能按值提交、续查。独立 Inputs 无需网络客户端。
- [x] 2.4 按[服务专项](../../docs/testing/service.md#cli-与客户端)使用隔离目录、独立 `JR_HOME` 和回环端口。
  核对旧槽表、授权目标、未授权时无作业或附件、成功后可取回原字节、受理不明按原号续查不重发。

  ```sh
  node tests/service/service-client.integration.ts
  node tests/service/service.integration.ts
  ```

- [x] 2.5 运行 `bun run gate --scope execution --scope service`，核对漏选与跳过项，复跑受影响的值和槽位用例。
  记录平台、命令、观察和未覆盖范围，区分源码与制品。每项勾选前完成相应验证和[知识交接](../../docs/records/README.md#交付前反查)。

| 回环输入（每次记录查槽、补件和作业 PUT 次数及正文） | 应观察到 |
| --- | --- |
| 普通值或已有内容引用，先不启用交接，再显式传基准 | 前者不查槽，后者查一次，均不补件 |
| 只声明 `/src`，把 `{$file: "a"}` 从 `label` 移入 `src` | 各查一次。槽外原样提交；槽内 Remote 和无基准客户端不读不提交，获授权后只将 `src` 换成 `{sha256, size}` |
| 槽外同名键带 `schedule`；再单独把 `$eagle`、`$library` 放入槽内 | Remote 原样发送前者的调度，后两者分别拒绝 |
| 父声明 `/via` 和 `/via/$inner/src`，子从空槽改为声明 `/src` | 同一子输入从普通数据变为须授权 |
| `opaque` 内未解析的引用、被变体覆盖的路径 | 均不读取 |
| HTTP 200 返回坏表项；改用合法表但缺目标绑定 | 均不发单，只有前者带槽表响应状态 |
