# Mihomo 连接摘要、受信观测与单次测量

适用 Windows Verge 服务模式和 Node.js 24.18+。JR 只交付采样时间、连接数与累计字节；明细和主动测量仅供受信 Node 应用直接调用。

插件按 Windows 的 `SystemRoot` 定位身份程序，以当前执行用户访问生产管道。先核准执行身份与读取范围；JR 的 `readOnly` 只声明动作性质。查声明或预览可以先核对调用形状，实际执行才读管道。

## 用 JR 判断连接负载

从源码制包时，在 JR 仓库根运行 `bun run setup:dev`，再进入 `plugins/extensions/mihomo` 运行 `global-jr pack ../mihomo.tgz`。打包需要 Bun、pnpm 11.9.0 和 tar。已有包时直接接入。

将 `mihomo.tgz` 放在使用方项目的上一级。在项目的 `jr.yaml` 声明：

```yaml
plugins:
  monitor: {package: '@just-run/mihomo'}
```

在项目目录运行 `global-jr add ../mihomo.tgz --project .`，用 `global-jr plugin info mihomoSummary --kind action --alias monitor --project .` 核对绑定。保存请求为 `summary.yaml`：

```yaml
run: {$monitor.mihomoSummary: {}}
```

用 `global-jr preview summary.yaml` 预览，获准后运行 `global-jr run summary.yaml`。唯一动作 `mihomoSummary` 只接受空对象，GET 一次 `/connections`。首项 `result` 只含四个字段，例如：

```json
{"observedAt":1700000000000,"connectionCount":2,"uploadTotal":0,"downloadTotal":null}
```

`observedAt` 是读完连接帧的 Unix 毫秒。连接数含无链行，`connections: null` 计零行，缺键则失败。累计字节为 `null` 表示缺测，与已测得的零字节不同。

## 在受信 Node 进程内观测

用 `pnpm add ../mihomo.tgz` 安装同一包。两个 Node 入口均带类型，运行时只需 Node。原名、连接标识、目标、规则和进程信息仅供进程内归因；日志、进度、回执和历史只保留脱敏结果。

从 `@just-run/mihomo/observe.mjs` 导入，读取时可传入 `AbortSignal`：

- **目录与连接**：`readController(signal?)` 依次 GET `/providers/proxies`、`/proxies`、`/connections`。结果 `{providers, proxies, connections, observedAt}` 保留各帧外层键，时间取自末帧。三帧不是原子快照；任一帧无效即停止。

  代理保留字典键、名称、类型、来源、当前选择和存活状态。`all: []` 仅表示原值为数组，不代表组内没有成员；原值缺失或为空值时返回 `null`。`history` 只保留末条，空数组与延迟零不同。
- **连续采样**：每个订阅用 `const read = connectionReader()` 创建读取函数，再串行调用 `await read(signal)`。读取器只复用管道名，每次重新 GET `/connections`，两项累计量都必须有效。

  坏行保留位置，返回 `null` 或仅保留有效归因字段。应用负责计时和归因。结束时取消在途调用并丢弃读取函数。
- **混合端口**：单独获准后用 `mixedPort(signal?)` GET `/configs`，只返回 1–65535 的整数。使用端口另需授权。

连接行按原序保留身份、实走链、计数和归因依据。`processPath` 仅在缺少进程名时回退到文件名，忽略 URL。仅 `readController` 返回连接的网络类型和目标 IP。

## 在受信 Node 进程内测量

从 `@just-run/mihomo/measure.mjs` 导入。两项操作各需独立授权和 `AbortSignal`，互不触发。调用方在发起前按自己的策略核准目标、时机和额度。例如，巡检程序可先预扣预算，将失败请求也计入限额。

- **叶节点延迟**：`leafDelay(name, url, signal)` 经管道让指定叶节点访问站点。调用方确认该叶可直接寻址、字典键等于原名，并批准 HTTPS 根地址（小写公共 DNS 名，最多 80 字符，无端口，以 `/` 结尾）。控制器等待 4000 ms，期望 HTTP 200–399。

  返回毫秒数，零表示测量失败；仅此操作将控制器 503/504 转为零。
- **本次出口**：`queryExit(port, signal)` 向本机回环的指定混合端口发一次 CONNECT，在隧道内校验 TLS 并 GET `https://api.ipquery.io/?format=json`（最多 16 KiB）。返回解析后的 `unknown`，应用校验业务字段并脱敏。

  该结果仅代表本次请求，不能归因到叶节点。非取消的传输错误用 `stage` 区分 `proxy`（建隧道）和 `ipquery`（隧道内）。

## 离线开发验证

准备主线开发环境后，在仓库根运行 `bun run gate --plugin extensions/mihomo`。只复跑合成夹具可用 `node --test plugins/extensions/mihomo/test/mihomo.test.ts`。

用 Bun、pnpm 11.9.0 和 tar 运行 `node plugins/extensions/mihomo/test/mihomo.integration.ts`，核对同一个插件包的 JR 动作与 Node 入口。

两种验证都替换身份进程和网络。

## 时限与失败

单次操作共限 5 秒，含身份解析或建隧道。管道每帧限 16 KiB 响应头、8 MiB 正文。不重试、不跟随重定向、不回退直连。

Node 调用取消时抛出 `AbortError`。其他失败按 `code` 的 `MIHOMO_` 前缀和后缀区分：`UNSUPPORTED`（平台）、`DENIED`（权限）、`UNAVAILABLE`（身份或传输）、`TIMEOUT`（超时）、`TOO_LARGE`（超限）、`INVALID_RESPONSE`（参数或协议无效）。

读取失败不能当作零流量。
