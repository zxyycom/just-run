# Magpie 路由与原生转发

用 [`jr-magpie status`](#查询路由和选择账户) 确认本机网关的名称和端口。应用只需这两项时，可直接[从 Node 查询](#只读状态)。
需要向供应商发送材料时，先选账户和协议，再用 [JR 动作](#在-jr-项目中转发)或 [Node 模块](#原生转发)调用 `native`。调用方负责编码请求和解释结果。

需要 Node.js 24.18+；实际查询和转发还需要运行中的本机 Magpie。按手里的制品选择入口：

| 入口 | 准备 | 下文的 `jr-magpie` 换成 |
| --- | --- | --- |
| 独立命令 | 在制品根目录运行，保留同级的 `magpie/` 说明和契约 | `node jr-magpie.mjs` |
| 含 `jr.yaml` 的完整插件包 | [安装包](#在项目中安装插件包)后，用 `global-jr deps magpie --in .` 核对命令 | `global-jr exec --in . --from magpie -- jr-magpie` |
| 仓内联调 | 在 JR 仓库根运行 `bun run setup:dev` 和 `bun run setup:plugin extensions/magpie` | 进入 `plugins/extensions/magpie`，用 `jr` |

## 在项目中安装插件包

准备带匹配版本 Settings 的完整 JR、pnpm 11.9.0 和 tar。将 `magpie.tgz` 放在含 `package.json` 的消费项目中。使用 JR 命令或动作时，还要有 `jr.yaml`。

在项目根目录运行 `global-jr add ./magpie.tgz --in .`。要向下游公开完整包的命令树，挂载 `magpie#cli/jr-magpie`。

[单选模块包](#从源码制包)只供 Node 导入，没有 JR 命令或动作；独立命令不提供 Node 包入口。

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

[安装插件包](#在项目中安装插件包)后按 `package.json` 的 `exports` 导入。完整包同时导出 `./status` 和 `./native`，单选包只导出所选模块。两种包均附所选模块的类型。

### 只读状态

把以下内容保存为 `check.mjs`，在消费项目根目录运行 `node check.mjs`：

```js
import { status } from "@just-run/magpie/status";

console.log(await status()); // 例如 { port: 3425, name: "magpie" }
```

`status({ signal, run } = {})` 只取 [`gateway` 路径](#本机设置发现与发送)，读出端口后用 `GET /api/hello` 核对服务身份。成功时返回 `{port, name: "magpie"}`，无需路由缓存或模型请求。

| 如何取得 `gateway` | `jr-magpie status` 和 JR 动作 `status` | Node 模块 `@just-run/magpie/status` |
| --- | --- | --- |
| 使用默认路径、静态设置或环境变量已覆盖取值请求 | 直接读取文件 | 直接调用 `status()` |
| 需要运行设置中的动作 | 默认在受信全局项目中执行本地动作 | 使用 `@just-run/settings/explicit`，由宿主传入 `status({ run })`；缺少 `run` 时失败 |

`run(request, jrHome)` 的类型为 `RunSettingsRequest`。它收到未展开的 `{run, defs?}` 副本和全局项目根。内联取值异步返回路径，文件请求返回声明范围内的对象。取值失败或路径无效时直接报错。

可传 `AbortSignal` 作为 `signal`。查询超时为 10 秒。取消或超时后不再启动下一层取值，查询报 `AbortError`；已开始的 `run` 不能被强制中断，可能要等它结束。

要让取值动作沿用 JR 宿主的绑定、额度和取消，见[装配状态查询](docs/status.md)。该示例组合的是 Node 模块，直接调用 JR 动作 `$magpie.status` 仍使用默认全局执行端。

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

JR 动作和 Node 入口使用同一份 Settings 声明。两个路径都须为本机绝对路径，优先级从高到低为进程环境变量、用户层、全局层、默认路径。

- `gateway` / `JR_MAGPIE_GATEWAY`：默认读取 `~/.config/magpie/gateway.json` 中的端口和实例标识。连接地址固定为 `127.0.0.1`。
- `cacheDir` / `JR_MAGPIE_CACHE_DIR`：默认使用 `~/.cache/jr-magpie`。指定当前用户目录下的私有子目录；隔离测试可用系统临时目录下的专属子目录。`magpie.json` 含路由标识，仅供本机使用。

全局接入后，用以下命令创建模板、填写后核对来源。只在项目内接入时，两条命令都加 `--in .`。

```sh
global-jr settings init magpie --scope user
global-jr settings explain magpie
```

只允许受信方管理设置、环境变量和全局项目。命令、JR 动作和 `./native` 可以用全局动作按需取值。
例如 `cacheDir: {$cachePath: {}}` 要求动作返回绝对路径。已设缓存环境变量或只查 `status`、`models` 时，不调用该动作。

一次查询或发送共用一个 Settings 实例。`first` 在本次操作内复用同一请求首次成功的值；下一次操作重新取值。要在操作内每次读取路径时都重算，用 `load: each` 的请求文件。

`providers`、`accounts` 和 `native` 复用同一实例的缓存。缓存缺失、损坏或实例变化时，插件查询服务标识和账户列表。同进程的并发查询共享这次发现。

每次发送前（包括缓存命中）确认服务身份并重新读取实例标识；无法确认或实例变化时不发送。缓存命中且确认成功时，`native` 发一次 POST。发生任何错误（包括拒绝建连、HTTP 错误、超时、取消、响应中断或无效 JSON）时不自动补发。

## 从源码制包

准备 Bun、pnpm 11.9.0、tar 和完整 JR。核对随版 `packages/settings/package.json` 的版本与 Magpie 的依赖声明一致，并且 `exports` 含 `./explicit`。

1. 在仓库外新建空的作者目录。只复制 Magpie 的 `package.json` 及其中 `files` 列出的文件和目录，保留相对路径。这样生成类型时不会沿仓内工作区链接解析 Settings 源码。
2. 在新目录运行 `global-jr install --in .`，核对 Settings 来自随版包，保留新生成的锁和来源映射。
3. 按交付目标构建。选中 Node 模块时，另在作者项目准备 TypeScript 7 和对应平台的编译器。

| 交付目标 | 在作者目录执行的命令或构建请求选项 |
| --- | --- |
| 独立运行命令 | `global-jr build`，保留 `jr-magpie.mjs` 和 `magpie/` |
| JR 入口、Node 模块及类型 | `global-jr pack ../magpie.tgz` |
| 单个 Node 模块及类型 | `target: pack`，指定 `entries: {modules: ["./status"]}` 或 `entries: {modules: ["./native"]}` |
