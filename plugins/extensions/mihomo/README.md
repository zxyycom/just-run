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

在项目目录运行 `global-jr add ../mihomo.tgz --in .`，用 `global-jr show mihomoSummary --kind action --from monitor --in .` 核对绑定。保存请求为 `summary.yaml`：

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

连接行按原序保留身份、实走链、计数和归因依据。只有慢帧（`readController`）返回网络类型和目标 IP。

### 核对两份进程名

默认的 `metadata.processPath` 在 `process` 缺少或空白时回退到文件名，允许相对路径。字符串 `unknown` 会阻止回退。
默认入口排除含 `://` 的路径，但 `file:/Dir/App.exe` 仍可回退到 `App.exe`；证据投影会拒绝这种路径。

若一个名称字段类型错误，默认入口只在其余字段通过校验时保留另一侧的合格名称，此时路径须为绝对路径。若还伴有网络或流量字段错误，快帧该行返回 `null`，慢帧拒绝整帧。

名称字段类型正常时，默认快帧仍忽略网络字段的类型错误。需要识别这些错误或判断名称冲突时，改用同一模块的 `withProcessEvidence`，调用参数和读取次数不变：

```js
import { withProcessEvidence } from "@just-run/mihomo/observe.mjs";

const read = withProcessEvidence.connectionReader();
const frame = await read(); // 慢帧改用 (await withProcessEvidence.readController()).connections
const comparisons = frame.connections.map(row => {
  if (!row?.otherFieldsValid || !row.metadata) return null;
  const { fromProcess, fromPath } = row.metadata;
  let relation = null;
  if (fromProcess.name && fromPath.name) {
    relation = fromProcess.name.toLowerCase() === fromPath.name.toLowerCase() ? "match" : "conflict";
  }
  return { fromProcess, fromPath, relation };
});
```

示例把 `Alpha.exe` 和 `Beta.exe` 判为冲突，仅大小写不同则一致。只有一侧可用时保留该名称和另一侧的状态，`relation: null` 表示未比较。归类由应用决定。

#### 怎样判断依据能否使用？

归因前排除 `null` 行和 `otherFieldsValid: false` 的行。`true` 只表示名称以外的字段通过校验，缺测仍为 `null`。

快帧在裁去 `network` 和 `destinationIP` 前检查类型，类型错误时标为 `false` 并保留有效字节。身份、链或计数损坏时也标为 `false`，这些流量字段一起置空。慢帧遇到这两类错误仍拒绝整帧。

证据投影用 `metadata.fromProcess` 和 `metadata.fromPath` 代替 `process` 和 `processPath`。各自的 `state` 决定 `name`：

- `present`：保留进程名或绝对路径尾名及其大小写。支持盘符根路径、UNC 文件路径和以单个 `/` 开头的绝对路径；含空格的文件名限 `.exe`。
- `missing`：缺项、`null`、空白或 `unknown`（忽略大小写）。`name` 为 `null`。
- `invalid`：类型错误、相对路径、URL 或有命令行迹象等。`name` 为 `null`，仍可检查另一份依据。

字段应是单个名称或路径。`OneDrive - Lab` 和 `Baker - Test.exe` 中的独立连字符可保留。
遇到双引号、`.exe/` 或空白后另起的 `-x`、`./helpers`、`..\helpers` 等参数迹象时，舍弃这一侧，不从参数取尾名。

只凭文本无法区分合法路径 `/opt/Tools Lab/Baker.exe` 与命令 `/opt/Tools` 加参数 `Lab/Baker.exe`。如果来源可能混入这种命令行，先核实字段含义再归因。

## 在受信 Node 进程内测量

从 `@just-run/mihomo/measure.mjs` 导入。两项操作各需独立授权和 `AbortSignal`，互不触发。调用方在发起前按自己的策略核准目标、时机和额度。例如，巡检程序可先预扣预算，将失败请求也计入限额。

- **叶节点延迟**：`leafDelay(name, url, signal)` 经管道让指定叶节点访问站点。调用方确认该叶可直接寻址、字典键等于原名，并批准 HTTPS 根地址（小写公共 DNS 名，最多 80 字符，无端口，以 `/` 结尾）。控制器等待 4000 ms，期望 HTTP 200–399。

  返回毫秒数，零表示测量失败；仅此操作将控制器 503/504 转为零。
- **本次出口**：`queryExit(port, signal)` 向本机回环的指定混合端口发一次 CONNECT，在隧道内校验 TLS 并 GET `https://api.ipquery.io/?format=json`（最多 16 KiB）。返回解析后的 `unknown`，应用校验业务字段并脱敏。

  该结果仅代表本次请求。默认不读管道，没有叶节点归属依据。非取消的传输错误用 `stage` 区分 `proxy`（建隧道）和 `ipquery`（隧道内）。

## 在应用请求发送前核对原连接

只用于受信 Node 应用已获准的操作，另需获准读取本机连接。固定出口查询用 `queryExitWithVerification`，返回值与 `queryExit` 相同。
给 `queryExit` 追加参数不会开启核验。下例只允许应用能确认的实走链：

```js
import { queryExitWithVerification } from "@just-run/mihomo/measure.mjs";

function checkedExit(port, signal, authorize, acceptChain) {
  return queryExitWithVerification(port, signal, {
    authorize, timeoutMs: 250,
    allow: evidence => evidence !== null && acceptChain(evidence.chains),
  });
}
```

插件在原 CONNECT 隧道内校验 TLS，成功后才绑定这条连接、取证并征求 `allow` 的决定。只有同步返回 `true` 才在原连接上发一次 GET。
要允许未知时继续且不归因，可将条件改为 `evidence === null || acceptChain(evidence.chains)`。

### 核对应用自有的连接

在建立本次隧道前记下 `startedAt = Date.now()`，校验证书和目标身份成功后、发送前调用：

```js
import { verifyConnection } from "@just-run/mihomo/measure.mjs";

const evidence = await verifyConnection(
  { socket, proxyPort, host, port, startedAt }, signal, { authorize, timeoutMs: remainingMs },
);
```

`socket` 是仍可读写的原 TLS 连接，两端为回环地址，对端端口为 `proxyPort`。`host` 和 `port` 是隧道目标，ASCII 主机名须与 TLS 的服务器名称一致。

`verifyConnection` 在读取策略前固定连接对象、两端地址和端口、目标及 `startedAt`。复核时若身份改变，直接停止，不改认另一条连接。
应用负责取消和关闭连接，发送前须复核授权、时限和原连接状态。

### 如何使用依据和预算

两个入口都至多 GET 一次 `/connections`，无需累计量。按来源地址和端口找唯一连接，核对 TCP、目标主机与端口、连接标识、开始时间和非空链。

帧中 `start` 须带时区，按 Unix 毫秒落在建隧道前记录的时刻与核验开始之间。接受映射回环地址和 1–5 位的十进制端口字符串。若有入站地址或端口，也须与代理端一致。

- **停止操作**：父 `signal` 取消优先。原连接失效或权限拒绝也直接失败，包括接收正文期间的访问拒绝。`authorize()` 会多次同步复核授权；回调抛错或未返回 `true` 都按 `MIHOMO_DENIED` 处理。
  固定查询的授权与核验阶段用 `stage: "verification"` 标识。
- **决定归属**：`{ chains }` 只保留实走链原序，限进程内映射。帧中缺少必要依据、同源冲突、过期或普通读取失败时为 `null`。当前选组或另一次测量不能补证。
- **限制取证**：`timeoutMs` 取 0–2147483647 的整数，零则不读管道。超时或用 `verificationSignal` 单独取消取证时，结果为 `null`。

从绑定原连接到独立入口返回依据或固定查询调用 `allow`，授权复核、身份解析、管道读取、解码和匹配共用一份预算。同步回调返回后再检查耗时。

独立核验使用应用传入的剩余时限。固定查询还从取证预算中扣除 CONNECT 和 TLS 前的授权复核耗时。建隧道和握手的等待、`allow` 决策及发送前最后一次复核只计入固定查询的 5 秒总时限。

## 离线开发验证

准备主线开发环境后，在仓库根运行 `bun run gate --plugin extensions/mihomo`。只复跑合成夹具可用 `node --test plugins/extensions/mihomo/test/*.test.ts`。

用 Bun、pnpm 11.9.0 和 tar 运行 `node plugins/extensions/mihomo/test/mihomo.integration.ts`，核对同一个插件包的 JR 动作与 Node 入口。

两种验证都替换身份进程和网络。

## 时限与失败

除独立核验外，单次操作共限 5 秒，含身份解析或建隧道。管道每帧限 16 KiB 响应头、8 MiB 正文。不重试、不跟随重定向、不回退直连。

父 `signal` 取消时抛出 `AbortError`。其他失败看 `code`（前缀 `MIHOMO_`）：
`UNSUPPORTED`（平台）、`DENIED`（权限）、`UNAVAILABLE`（身份或传输）、`TIMEOUT`（超时）、`TOO_LARGE`（超限）、`INVALID_RESPONSE`（参数或协议无效）。

读取失败不能当作零流量。
