# 由受信全局项目装配状态查询

只需静态路径时，直接用 [Node 的 `status()`](../README.md#只读状态)，不用提供执行端。这里演示需要按设置计算路径时，怎样只向业务调用者开放无参动作 `magpieStatus`，把取值交给宿主的一个只读子动作。

## 准备项目

用同版完整 JR 和[含 `./status` 的 Magpie 包](../README.md#从源码制包)。在临时会话中将 `JR_HOME` 设为受保护的空目录的绝对路径，以下文件都放在这里。
已有全局项目时只合并所需声明，不覆盖原清单、锁或设置。

将包命名为 `magpie.tgz`，在 `package.json` 声明 Node 依赖：

```json
{"name":"status-host","private":true,"dependencies":{"@just-run/magpie":"file:./magpie.tgz"}}
```

## 固定私有动作和输入

`jr.yaml` 只公开外层组合。取值动作和使用槽位的 JS 动作放在私有的 `plugins` 下：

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

保留这份原生 YAML 和项目清单交给宿主解析，不把外层组合整体编译成独立入口。只有 `findGateway` 申请 `lookup`，否则父动作可能占着唯一额度等待子动作。

## 核准取值

在 `host.mjs` 里把 `trustedProject` 换成已核准的全局项目绝对路径，与 `JR_HOME` 的写法一致。
不要从请求、当前目录或待核对的 `jrHome` 推导这个值。取值函数返回当前用户的默认网关位置，可按实际安装位置调整。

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

## 试跑本地查询

创建 `settings/@just-run/magpie/settings.yaml`，只写：

```yaml
gateway: {$findGateway: {}}
```

这个适配器只核准 `{run: {$findGateway: {}}}`。换名、改参数或多出 `defs` 都会拒绝，不回退。这是示例的授权范围，不是 Magpie 对动作名的限制。

Settings 传来的是请求副本，仅用于比对。把**原槽位** `input.gateway` 交给 `ctx.get`，才能按宿主绑定调用并沿用额度和取消。不要传请求副本或另开按名执行的入口。

**授权前审查清单和实现**：`findGateway` 必须是本清单直接声明的本地只读 JS 函数，不是别名、`hosted` 目标，也没有被 `deployment` 改挂。
比对表达式不能证明目标来源，运行时不会替你完成这项审查。只允许受信方管理全局项目、用户设置和执行环境。

1. 在该目录确认 `JR_HOME` 指向这个项目。首次用 `global-jr install` 恢复全局项目依赖。要试动态取值，确认用户层没有覆盖 `gateway`，且未设置 `JR_MAGPIE_GATEWAY`。
2. 把 `run: {$magpieStatus: {}}` 保存为 `check.yaml`。执行 `global-jr preview --global check.yaml`，核对动作名和空输入。在输入里加 `gateway` 应被拒绝。
3. 运行本机 Magpie 后执行 `global-jr run --global check.yaml`，首项的 `result` 应只有 `name: magpie` 和实际端口 `port`。

## 只向服务开放组合

在相同的受信 `JR_HOME` 下使用已授权接入的实例。新实例首次启动前在服务配置加入 `init: {limits: {lookup: 1}}`，已有实例须具备此额度。
以下用默认实例；具名实例的每条服务和批次命令都加 `--instance 名称`。

1. 将 `target.yaml` 写为 `{manifest: /srv/status-host/jr.yaml, entry: status}`，替换为服务端实际清单绝对路径。
2. 管理员运行 `global-jr service manage preview-attach --file target.yaml`，核对目标、修订和开放范围。只允许 `magpieStatus`，不能开放两个私有动作。
3. 批准后把 `preview.revision` 的值作为顶层 `revision` 加入副本 `approved.yaml`，运行 `global-jr service manage attach --file approved.yaml`。
4. 选一个未用过的提交号，如 `status-1`。运行 `global-jr batch submit --id status-1 check.yaml`，用 `global-jr batch wait status-1` 核对首项结果。
