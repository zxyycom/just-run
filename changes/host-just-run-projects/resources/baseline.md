# 托管改造开工基线

2026-12-18，Windows、Node.js 24.20.0、Bun 1.4.0、pnpm 11.9.0。核对 JR `9a8566b` 和固定的 scheduler-core `93acd32`。以下是改造前的行为，不是新功能的验收结果。

## 两个项目与一个服务

在临时目录启动仅监听回环地址的测试实例，服务端注册原样返回输入的 `echo` 模块。两个独立使用方分别用别名 `alpha`、`beta` 引用[服务项目](../../../plugins/just-run/service/jr.yaml)，使用同一普通授权。各自用 `submit` 提交带来源标记的请求，再用 `wait` 查询对方的提交号。

两次交叉查询都取得了正确的来源标记。动作结果均含 `stdout`、`stderr`、`exitCode`，测试端解析 `stdout` 后才读到逐项结果。[服务动作](../../../plugins/just-run/service/index.ts)已有终端调用路径，[客户端](../../../src/client.ts)能直接取得回执。需要补的是可供动作组合的返回路径。

另把服务项目绑定为 `svc`，加载[目标请求](acceptance.md#一次提交与两个客户端)。`svc.submit` 存在，`svc.request` 在预检时报“未绑定实例”。这是第一个待实现的用例，尚未发出网络请求。

## 选源与恢复

在同一使用方清单依次将 `lib` 指向本地清单和已声明的直接包，提供方都公开 `sample`。用 `loadProject` 查 `lib.sample`，再用 `openCatalog` 按 `project`、`alias`、`action` 注册。两种来源本地加载均成功，注册均被[发行记录检查](../../../src/catalog.ts)拒绝。直接配置带版本的模块则注册成功。这个对照用临时包目录；实际离线打包和安装由下方工作流另验。

[受信绑定表](../../../src/catalog.ts)按名称和版本查找实现，[运行时](../../../src/runtime.ts)查重也使用版本。仅放宽注册条件不能隔离同版源码的前后两次实现。[项目切版工作流](../../../workflows/project-host.ts)已验证发行旧件缺失、同版换件和补回原件时的接续边界。

在本地清单中把 `sample` 绑定到含 `run: {$echo: A}` 的 YAML 文件。只加载一次项目，用两个批次分别调用，中间只把文件中的 A 换成 B。实际依次返回 A、B。这符合本地联调行为，也表明托管场景只保留内存中的模块引用不足以固定组合内容。

## 触发与查重

对照[常驻应用调查](../../../docs/records/investigations/261218-embed-runtime-and-triggers.md)复跑合成输入：

- 同一调用键按轮次取值，三个批次输入 1、1、2，采样只执行两次。替换排序回调后选择由 A 变成 B。
- 从上限 100 同步写入 10、10、100。内核产生两份有效增量，异步通知中回读的上限却都是 100。提醒需要保留变化发生时的值。
- 额度 100，两个任务各申请 60。第一个失败结算后占用归零，第二个可以运行；按实际消耗把上限调至 40 再结算，第二个等待。预留量和累计余额应分开观察。

固定版本的[调度内核](../../../vendor/scheduler-core/README.md)提供准入、增量和恢复，未提供定时驱动或状态触发器。[调度适配](../../../src/scheduler.ts)的订阅只携带修订号与变化类型。开工可从服务项目和绑定入手，真实触发器接入需完成[上游交接](acceptance.md#调度器交接)。

## 回归入口

从 JR 仓库根运行，以下八项均已通过。使用临时目录、合成输入、回环端口和隔离的离线包存储；包工作流需要系统允许在临时目录创建联接。

| 覆盖 | 命令 |
| --- | --- |
| 结构化组合、嵌套额度与跨批共享 | `node workflows/composition.ts` · `node workflows/scheduled.ts` |
| 原队序、恢复、保存失败与旧件隔离 | `node workflows/recover.ts` · `node workflows/host.ts` · `node workflows/project-host.ts` |
| 连接、授权、重复提交和批次控制 | `node workflows/service.ts` |
| 直接包、源码与包切换、回调和资源 | `node workflows/package-project.ts` · `node workflows/plugin-package.ts` |
