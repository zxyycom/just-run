# Design

插件只核对原连接，应用根据实走链或未知决定归属与放行；授权和原连接有效性始终是前提。

## Context

`79067c7` 的 `queryExit(port, signal)` 没有发送前决策点。旧实现可能静默忽略追加的策略参数，因此核验使用[独立具名入口](../../docs/records/decisions/261231-verify-mihomo-original-connection-before-send.md)。
[连续观测](../../plugins/extensions/mihomo/observe.ts)需要有效累计量，也不能替代本次连接的核验。

## Goals / Non-Goals

仅在受信 Node 进程内，原操作与本机取证分别获准后核验。两参数查询不读管道，单独观测不触发测量，JR 仍只提供四字段摘要。

## Decisions

### Intended Change

[`measure.mjs` 的两个入口](../../plugins/extensions/mihomo/README.md#在应用请求发送前核对原连接)复用核验逻辑，传输责任不同：

- `queryExitWithVerification(port, signal, options)` 在原 CONNECT 隧道内校验 TLS，成功后绑定原连接并取证。
  只有 `allow` 同步返回 `true` 且再次确认授权和原连接有效，才在原连接发一次业务 GET。返回值仍是出口查询结果。
- `verifyConnection(original, signal, options)` 在读取策略和首次授权回调前固定应用已校验的连接对象、端点、目标和时间窗。插件只返回依据；发送前复核、传输、取消与关闭归应用。

确认原连接存活、两端回环且对端为指定代理端口后，至多读一次 `/connections`。接受映射回环地址和 1–5 位十进制端口字符串。
先按源地址和端口确认唯一，再核对 TCP、目标主机与端口、可选入站端点、唯一标识、建隧道至核验开始的时间窗和非空链。

### Resulting Impacts

- 交给 `allow` 或独立返回的依据只有原序 `{ chains }`。缺项、歧义、过期、普通读取失败、子超时或用 `verificationSignal` 单独取消取证时为 `null`。普通快帧仍要求两项累计量。
- 交付前复核授权、原连接和父操作。父取消优先，权限拒绝和原连接失效也必须停止。`authorize()` 未同步返回 `true` 时拒绝，固定查询的授权和核验错误用 `stage: "verification"` 标识。
- 取证结束时关闭取证请求和响应，等待身份进程关闭，清理计时器和监听。取证预算为零时不读管道。
- 从绑定到交付，授权复核、身份解析、读取、解码和匹配共用[取证预算](../../plugins/extensions/mihomo/README.md#如何使用依据和预算)，同步回调返回后也检查耗时。独立入口使用应用给出的剩余时限。

固定查询另扣 CONNECT 和 TLS 前的授权复核耗时。建隧道与握手的等待、`allow` 和发送前最后复核只计入固定查询的 5 秒总时限。

## Risks / Trade-offs

先剔除同源坏行会把冲突误判为唯一。只看正文断流又可能把请求上的权限拒绝误判为普通失败，让宽松策略错误放行。两种情况都要在应用决定前区分，日志和错误不携带连接明细或回调原文。

## Open Questions

无。[新旧调用对照](tasks.md#离线验收证据)确认核验只影响显式选择的这一次操作。
