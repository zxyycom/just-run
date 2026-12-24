# Magpie 路由与原生转发

用 `jr-magpie` 查询本机网关和账户。需要转发时，由 JR 项目显式调用 `native` 动作，协议编码与结果解释由调用方负责。

需要 Node.js 24.18+ 和运行中的本机 Magpie。按手里的制品选择入口：

- **独立命令**：在制品根目录用 `node jr-magpie.mjs` 代替下文的 `jr-magpie`，保留同级的 `magpie/` 说明和契约。
- **插件包**：在消费项目中运行 `global-jr add ./magpie.tgz --project .`，以实际包路径为准。用 `magpie#cli/jr-magpie` 挂载命令树，动作按依赖别名调用。
- **作者目录**：在 JR 仓库根运行 `bun run setup:dev` 和 `bun run setup:plugin magpie`。进入 `plugins/magpie`，用 `jr` 代替 `jr-magpie`。用 `global-jr pack ../magpie.tgz` 生成插件包，或 `global-jr build` 生成独立命令。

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

按[原生请求契约](resources/native.schema.json)填写实际供应商、相对路径和允许的协议头。`body` 是已编码的 JSON 对象，其中的 `$ref` 和 `$merge` 按数据原样传递。插件负责写入账户选择头和内容类型。

Node 消费方可从 `@just-run/magpie/resources/native.schema.json` 读取同一契约。JR 插件离线校验账户别名时，用 `import { accountSchema } from "@just-run/magpie/native"` 获取其中的 `properties.account`。这只能检查格式，账户是否可用由发送时的路由决定。

需要更新账户路由时，从同一个模块导入 `refresh`，执行 `await refresh({}, { signal })`。它会查询本机网关并更新缓存，不发送模型请求。仅在用户要求刷新时调用。

本地命令实现可从 **JR 打包后的插件包** 直接导入发送函数，复用同一份参数检查、账户选择与不补发约束：

```js
import native from "@just-run/magpie/native";

export function send(request, signal) {
  return native(request, { signal });
}
```

只有获得发送授权后才调用 `send`。通过 `global-jr pack` 生成包内的 Node 入口，普通源码目录和仅含独立命令的目录不提供此导入。

**将对应命令中的 `preview` 换成 `run` 会转发材料，可能计费。** 插件向本机 `/v1/magpie/native/{provider}/{path}` 发送 POST，拒绝重定向，成功时返回原始 JSON。

## 本机设置、发现与发送

插件通过 JR Settings 统一读取路径，JR 动作和 Node 入口使用同一声明。`gateway` 和 `cacheDir` 只接受全局层、用户层和受信进程环境变量，不接受项目目录层。可用 `global-jr settings init magpie --scope user` 创建设置，再用 `settings explain magpie` 核对最终值和来源；环境变量优先于文件层。未设置时使用下列默认路径。路径须为本机绝对路径。

- `gateway` / `JR_MAGPIE_GATEWAY`：默认读取 `~/.config/magpie/gateway.json` 中的端口和实例标识。连接地址固定为 `127.0.0.1`。
- `cacheDir` / `JR_MAGPIE_CACHE_DIR`：默认使用 `~/.cache/jr-magpie`。指定当前用户目录下的私有子目录；隔离测试可用系统临时目录下的专属子目录。`magpie.json` 含路由标识，仅供本机使用。

`providers`、`accounts` 和 `native` 复用同一实例的缓存。缓存缺失、损坏或实例变化时，插件查询服务标识和账户列表。同进程的并发查询共享这次发现。

每次发送前（包括缓存命中）确认服务身份并重新读取实例标识；无法确认或实例变化时不发送。缓存命中且确认成功时，`native` 发一次 POST。发生任何错误（包括拒绝建连、HTTP 错误、超时、取消、响应中断或无效 JSON）时不自动补发。
