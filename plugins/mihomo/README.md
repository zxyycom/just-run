# Mihomo 连接摘要与单次测量

适用于 Windows 上 Verge 服务模式的当前执行用户，Node.js 24.18+。先核准执行身份和读取范围。只解析该用户的生产管道，不接收地址、身份、凭据或配置路径，不修改控制器。JR 的 `readOnly` 不代表已授权。

## 在 JR 里判断连接负载

在 JR 源码根按锁恢复依赖后，进入 `plugins/mihomo` 用 `global-jr pack ../mihomo.tgz` 打包（需要 JR、Bun、pnpm 11.9、tar 和仓库开发依赖）。把包放到使用方目录的上一级。在使用方的 `jr.yaml` 声明：

```yaml
plugins:
  monitor: {package: '@just-run/mihomo'}
```

运行 `global-jr add ../mihomo.tgz --project .`，再用 `global-jr plugin info mihomoSummary --kind action --alias monitor --project .` 核对绑定。将下列请求保存为 `summary.yaml`：

```yaml
run: {$monitor.mihomoSummary: {}}
```

`global-jr preview summary.yaml` 不读管道。获准后执行 `global-jr run summary.yaml`。唯一动作只接受空对象，只取一次 `/connections`。例如首项的合成 `result`：

```json
{"observedAt":1700000000000,"connectionCount":2,"uploadTotal":0,"downloadTotal":null}
```

`observedAt` 是帧读完的 Unix 毫秒。连接数含无链行，列表为 null 时按空表算，缺键失败。累计字节缺测为 null，不能当成 0。使用方可自行比较 `result.connectionCount >= 2`。明细含敏感信息，不进入 JR 返回值。

## 受信 Node 进程读取

直接用 pnpm 安装同一压缩包。以下接口带类型，不需要 JR 或 Bun。导入不读取、不测量。

```js
import { readController, connectionReader, mixedPort } from "@just-run/mihomo/observe.mjs";

export async function sample(signal) {
  const snapshot = await readController(signal);
  const read = connectionReader();
  const next = await read(signal);
  return next.uploadTotal === snapshot.connections.uploadTotal;
}
```

- `readController(signal?)` 依次 GET `/providers/proxies`、`/proxies`、`/connections`，返回 `{providers, proxies, connections, observedAt}`，保留三帧外层键。非原子；任一帧无效则停止。保留代理字典键、名称、类型、来源、当前选择和存活状态；`all` 用空数组表示原值为数组，其他为 null；`history` 仅留末条延迟，空数组不同于延迟 0。
- 每个订阅创建一个 `connectionReader()`，串行调用返回的 `read(signal?)`。只复用管道名，每次重新取连接帧并要求两项累计量有效。坏行不影响总量，不能用于归因的行可能为 null 或只含名称依据。调用方自行计时、核对身份与实走链。结束时取消在途调用并丢弃读取器。
- 单独授权后才用 `mixedPort(signal?)` 读一次 `/configs`，只返回 1–65535 的整数。读到端口不代表获准使用。

原名、连接标识、目标、规则和进程信息只在受信进程内短暂使用。路径只作文件名回退。不要把明细、配置或测量原文写入日志、回执、进度或历史。回放直接读合成样本，不调用这些接口。

## 两项独立授权的测量

仅从 `@just-run/mihomo/measure.mjs` 导入。调用方先复核许可、场景时效、互斥和限频，预扣预算，失败也计费。两项都必须传入 `AbortSignal`，信号不代替授权。未获准或预算不足时不要调用。

| 调用 | 单次影响和返回值 |
| --- | --- |
| `leafDelay(name, url, signal)` | 调用方确认键与原名相同、确为可直接寻址的叶节点，选定已批准的 HTTPS 根地址（小写公共 DNS 名，最长 80 字符，无端口）。经管道请求该叶的延迟，控制器访问站点，等待 4000 ms，期望 HTTP 200–399。返回毫秒数；0 表示测量失败，仅此处将控制器 503/504 转为 0。 |
| `queryExit(port, signal)` | 只向本机回环指定混合端口发一次 CONNECT，在该隧道内校验 TLS，GET 固定的 IPQuery JSON（最多 16 KiB）。非取消的传输错误用 `stage` 区分 `proxy`（建隧道）与 `ipquery`（隧道内）。返回未经业务校验的 `unknown`；应用验证、脱敏并保存，不能把本次出口归因到叶节点。 |

每次调用共用 5 秒时限，含身份解析或建隧道。管道每帧限 16 KiB 响应头、8 MiB 正文。两种测量互不触发；无重试、重定向、直连回退。取消抛出 `AbortError`，其余失败按 `MIHOMO_` 前缀区分 `UNSUPPORTED`（平台）、`DENIED`（权限）、`UNAVAILABLE`（身份或传输）、`TIMEOUT`、`TOO_LARGE`、`INVALID_RESPONSE`（协议或参数无效）。失败不能当作零流量。
