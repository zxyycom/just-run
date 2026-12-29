# 由受信全局项目装配状态查询

要让取值动作沿用 JR 宿主的绑定、额度和取消，把 [Node 的 `status()`](../README.md#只读状态)接到只读组合 `magpieStatus`。业务调用者只传 `{}`。只用静态路径的 Node 应用可以直接调用 `status()`。

本例分两步选择：受信项目固定可调用的 `findGateway` 及其输入；查询时才读取 `gateway`。如果静态值已覆盖取值请求，宿主就不调用 `findGateway`。

## 准备项目

准备 Node.js 24.18+、pnpm 11.9.0、tar、带匹配版本 Settings 的完整 JR 和[导出 `./status` 的 Magpie 包](../README.md#从源码制包)。实际查询需要本机 Magpie。

在临时会话中将 `JR_HOME` 指向当前用户拥有、其他用户不可写的空目录，使用本机绝对路径。进入该目录，以下文件路径均相对它，按需创建父目录。接入已有项目时只合并所需声明，保留原清单、锁和设置。

将包命名为 `magpie.tgz`，在 `package.json` 声明 Node 依赖：

```json
{"name":"status-host","private":true,"dependencies":{"@just-run/magpie":"file:./magpie.tgz"}}
```

## 固定私有动作和输入

在 `jr.yaml` 中用 `plugins` 绑定私有动作：`query` 通过 `/gateway` 槽位按需调用 `findGateway`。只导出外层组合，并为服务声明入口 `status`：

```yaml
name: status-host
limits: {lookup: 1}
defs:
  noArgs: {type: object, additionalProperties: false}
plugins:
  findGateway:
    module: ./host.mjs#findGateway
    readOnly: true
    schema: $/defs/noArgs
    resultSchema: {type: string, minLength: 1}
    uses: {lookup: 1}
  query:
    module: ./host.mjs#query
    readOnly: true
    slots: [/gateway]
exports:
  actions:
    magpieStatus:
      module: ./status.yaml
      readOnly: true
      schema: $/defs/noArgs
  services:
    status: {actions: [magpieStatus]}
```

`status.yaml` 固定私有动作的输入，不引用 `$input`，业务调用者不能替换路径、根目录或动作：

```yaml
run: {$query: {gateway: {$findGateway: {}}}}
```

把原生 YAML 和清单交给宿主解析。将整个组合编成独立入口不能保证取值仍走宿主槽位。本例只有 `findGateway` 申请 `lookup`，以免父动作占着唯一额度等待子动作。

## 核准取值

在 `host.mjs` 中把 `"/srv/status-host"` 换成核准的项目绝对路径，与 `JR_HOME` 的写法一致。`trustedProject` 须独立指定，不能从请求、当前目录或待核对的 `jrHome` 推导。
`findGateway` 返回执行用户的默认网关文件路径，可按实际安装位置调整。

```js
import { homedir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { status } from "@just-run/magpie/status";

const trustedProject = "/srv/status-host";
const approved = { $findGateway: {} };

export function findGateway() {
  return join(homedir(), ".config", "magpie", "gateway.json");
}

export function query(input, ctx) {
  return status({
    signal: ctx.signal,
    async run(request, jrHome) {
      if (jrHome !== trustedProject ||
          !isDeepStrictEqual(request, { run: approved }) ||
          !isDeepStrictEqual(input.gateway, approved)) {
        throw Error("未核准的取值请求");
      }
      return ctx.get(input.gateway);
    },
  });
}
```

### 配置并核对取值请求

创建 `settings/@just-run/magpie/settings.yaml`，只写：

```yaml
gateway: {$findGateway: {}}
```

`run` 核对项目根、完整请求和槽位内容。本例只接受 `{run: {$findGateway: {}}}`，换名、改参数或多出 `defs` 都会拒绝。这项限制由示例适配器决定。

Settings 传来的是请求副本，仅用于比对。把**原槽位** `input.gateway` 交给 `ctx.get` 才能取用宿主绑定的子动作。传入副本或按名另开调用都不能替代这一步。

**执行前审查清单和实现**：本例要求 `findGateway` 是本清单直接声明的本地只读 JS 函数，不是别名、`hosted` 目标，也没有被 `deployment` 改挂。表达式相同不能证明目标来源。
只允许受信方管理项目、用户设置和执行环境；静态路径不经过 `run` 的核对。

## 试跑本地查询

1. 确认 `JR_HOME` 指向本项目，执行 `global-jr install` 恢复全局项目依赖。要试动态取值，确认用户层没有覆盖 `gateway`，且未设置 `JR_MAGPIE_GATEWAY`。
2. 把 `run: {$magpieStatus: {}}` 保存为 `check.yaml`。执行 `global-jr preview --global check.yaml`，核对动作名和空对象输入。另用副本在输入里加 `gateway`，预览应拒绝。
3. 执行 `global-jr run --global check.yaml`，首项 `result` 应只有 `name: magpie` 和实际端口 `port`。

要核对动态取值确实发生，可在隔离副本中只把设置改为 `gateway: {$findGateway: {other: 1}}`。外层请求仍能预览，运行时因取值请求不匹配而失败。恢复空参数后再试托管。

## 只向服务开放组合

选择已运行、已授权接入的测试实例。服务进程须使用同一个受信 `JR_HOME`，能读取设置和网关文件、访问本机 Magpie。托管时 `lookup` 额度由实例提供；项目清单的 `limits` 用于本地执行。

若需新建具名实例，先在该 `JR_HOME` 启用 JR 发行版，保留本例的清单和依赖。首次启动前配置 `init: {limits: {lookup: 1}}`。
步骤见 JR 安装目录的 `plugins/just-run/service/docs/operations/instances.md`。

以下用默认实例；其他具名实例的每条服务和批次命令都加 `--instance 名称`。用 `global-jr service health --connect-only` 核对进程身份。

1. 将 `target.yaml` 写为 `{manifest: /srv/status-host/jr.yaml, entry: status}`，替换为服务端实际清单绝对路径。
2. 管理员运行 `global-jr service manage preview-attach --file target.yaml`。核对清单路径、修订和开放范围：只允许 `magpieStatus`，没有两个私有动作。
3. 批准后把 `preview.revision` 的值作为顶层 `revision` 加入副本 `approved.yaml`。
   运行 `global-jr service manage attach --file approved.yaml`。修订变化时重新预览和核准。
4. 选未用过的提交号，如 `status-1`。运行 `global-jr batch submit --id status-1 check.yaml`，用 `global-jr batch wait status-1` 查原单。
5. 确认 `items[0].status` 为 `done`，`items[0].result` 中的名称和端口符合服务端环境。

本组合在托管提交时固定取值动作的实现，执行时才按服务进程的设置取路径。重新核准接入另一版后，新单使用新绑定，仍获准执行的旧单沿用提交时的绑定。
