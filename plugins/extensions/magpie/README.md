# Magpie 路由与原生转发

用 `jr-magpie` 查询本机网关和账户。需要转发时，由 JR 项目显式调用 `native` 动作，协议编码与结果解释由调用方负责。

需要 Node.js 24.18+；实际查询和转发还需要运行中的本机 Magpie。按手里的制品选择入口：

| 入口 | 准备 | 下文的 `jr-magpie` 换成 |
| --- | --- | --- |
| 独立命令 | 在制品根目录运行，保留同级的 `magpie/` 说明和契约 | `node jr-magpie.mjs` |
| 含 JR 清单的完整插件包 | 准备 pnpm 11.9.0 和 tar，在消费项目中运行 `global-jr add ./magpie.tgz --in .`，以 `magpie` 为别名 | `global-jr exec --in . --from magpie -- jr-magpie`，向下游公开命令树时挂载 `magpie#cli/jr-magpie` |
| 仓内联调 | 在 JR 仓库根运行 `bun run setup:dev` 和 `bun run setup:plugin extensions/magpie` | 进入 `plugins/extensions/magpie`，用 `jr` |

只拿到模块包时，[从 Node 导入](#从-node-调用)所选的 `./status` 或 `./native`，包中没有 JR 命令或动作。独立命令则不提供 Node 包入口。

## 从源码制包

使用仓库外的独立作者目录，准备 Bun、pnpm、tar 和带随版 Settings 的完整 JR。确认随版包提供 `@just-run/settings/explicit`，版本与 Magpie 的依赖声明一致。

1. 将 `package.json` 和其中 `files` 列出的文件及目录复制到空目录，保留相对路径。不要带入仓内联调用的 `pnpm-workspace.yaml`、锁和 `node_modules`，避免生成类型时沿多级源码链接解析依赖。
2. 在新目录运行 `global-jr install --in .`，核对 Settings 来自随版包，保留新生成的锁和来源映射。
3. 只交付独立命令用 `global-jr build`。要同时交付 JR 入口、Node 模块和类型，在作者项目准备 TypeScript 7 及对应平台的编译器，运行 `global-jr pack ../magpie.tgz`。

只交付一个模块时，在 `target: pack` 的构建请求中指定 `entries: {modules: ["./status"]}` 或 `entries: {modules: ["./native"]}`。

## 查询路由和选择账户

| 命令 | 用途 |
| --- | --- |
| `jr-magpie status` | 确认本机服务名称和监听端口 |
| `jr-magpie providers` | 查看供应商 ID 和各自的启用账户数 |
| `jr-magpie accounts [provider]` | 列出账户的启用状态和可选别名，可按供应商筛选 |
| `jr-magpie models` | 查询网关当前提供的模型 ID |
| `jr-magpie refresh` | 重新发现服务和账户，更新缓存并返回供应商摘要 |

变更账户或启用状态后先执行 `refresh`。按供应商的启用账户数选择：

- 只有一个且可路由时，可省略 `account`。
- 有多个时，从 `accounts` 结果中选取非空别名。停用或缺少有效路由标识的账户别名为 `null`。
- 没有可用账户或别名无法唯一匹配时，插件在发送前报错。

## 在 JR 项目中转发

将以下示例保存为 `request.yaml`。先用示例数据预览，输出包含请求正文。

```yaml
run:
  $magpie.native:
    provider: example
    path: v1/infer
    headers: {}
    body: {input: hello}
```

按动作来源选择预览方式：

| 动作来源 | 前提 | 离线预览 |
| --- | --- | --- |
| 全局 | 已全局启用 `magpie` | `global-jr preview --global request.yaml` |
| 消费项目 | 在项目的 `jr.yaml` 声明依赖。安装插件包后可写 `plugins: {magpie: {package: "@just-run/magpie"}}` | 在项目目录运行 `global-jr preview request.yaml` |

按[原生请求契约](resources/native.schema.json)填写供应商 ID、相对路径和允许的协议头。有多个启用账户时，用 `account` 指定[账户别名](#查询路由和选择账户)。
`body` 是已编码的 JSON 对象，其中的 `$ref` 和 `$merge` 按数据原样传递。插件负责写入账户选择头和内容类型。

**将对应命令中的 `preview` 换成 `run` 会转发材料，可能计费。** 插件向本机 `/v1/magpie/native/{provider}/{path}` 发送 POST，拒绝重定向，成功时返回原始 JSON。
失败时[不自动补发](#本机设置发现与发送)。若无法确认是否已送达，手动重试前先核对通道记录。

## 从 Node 调用

在普通消费项目里用同版完整 JR 运行 `global-jr add ./magpie.tgz --in .`。完整包和[单选包](#从源码制包)都提供所选模块的类型。

### 只读状态

```js
import { status } from "@just-run/magpie/status";

console.log(await status()); // 例如 { port: 3425, name: "magpie" }
```

`status({ signal, run } = {})` 只取 `gateway`，读取本机监听信息并通过 `GET /api/hello` 核对服务身份，不读取路由缓存或发送模型请求。
`signal` 可选。查询沿用 10 秒超时，取消或超时以 `AbortError` 报告；不会强行中断宿主提供的取值函数。

- 普通路径和已被高层值覆盖的请求不需要 `run`。与原 JR 动作不同，`./status` 使用 `@just-run/settings/explicit`，不加载默认的全局动作执行器。
- 需要计算路径时，由受信宿主提供 `run(request, jrHome)`（`RunSettingsRequest`）。它收到未展开的 `{run, defs?}` 副本和全局项目根，异步返回内联字段的值或文件请求声明的对象。
- 缺少执行端、执行失败或结果无效时报错，不改用默认执行器。

要在本地或托管动作里沿用 JR 的绑定、额度和取消，见[由受信全局项目装配状态查询](docs/status.md)。

### 原生转发

```js
import native from "@just-run/magpie/native";

export function send(request, signal) {
  return native(request, { signal });
}
```

只有获得发送授权后才调用 `send`。发送沿用 JR 动作的输入、选账户和失败语义。

- 离线校验别名用同模块的 `accountSchema`（只检查格式）。随包的完整契约可直接阅读；要用 Node 包子路径导入，使用完整插件包，或在 `modules` 中另选 `./resources/native.schema.json`。
- 用户要求刷新时调用同模块的 `await refresh({}, { signal })`，查询本机网关并更新缓存，不发送模型请求。

## 本机设置、发现与发送

JR 动作和 Node 入口使用同一份 Settings 声明。两个路径从受信进程环境变量、用户层、全局层依次取值，须为本机绝对路径。

全局接入后，用以下命令创建模板、填写后核对来源。只在项目内接入时，两条命令都加 `--in .`。

```sh
global-jr settings init magpie --scope user
global-jr settings explain magpie
```

命令、原 JR 动作和 `./native` 可以用全局动作按需取值。例如 `cacheDir: {$cachePath: {}}` 要求动作返回绝对路径。已设缓存环境变量或只查 `status`、`models` 时，不调用该动作。

一次查询或发送共用一个 Settings 实例。`first` 在本次操作内复用同一请求首次成功的值；下一次操作重新取值。要在操作内每次读取路径时都重算，用 `load: each` 的请求文件。

- `gateway` / `JR_MAGPIE_GATEWAY`：默认读取 `~/.config/magpie/gateway.json` 中的端口和实例标识。连接地址固定为 `127.0.0.1`。
- `cacheDir` / `JR_MAGPIE_CACHE_DIR`：默认使用 `~/.cache/jr-magpie`。指定当前用户目录下的私有子目录；隔离测试可用系统临时目录下的专属子目录。`magpie.json` 含路由标识，仅供本机使用。

`providers`、`accounts` 和 `native` 复用同一实例的缓存。缓存缺失、损坏或实例变化时，插件查询服务标识和账户列表。同进程的并发查询共享这次发现。

每次发送前（包括缓存命中）确认服务身份并重新读取实例标识；无法确认或实例变化时不发送。缓存命中且确认成功时，`native` 发一次 POST。发生任何错误（包括拒绝建连、HTTP 错误、超时、取消、响应中断或无效 JSON）时不自动补发。
