# 受信设置提供方

从插件接入时先[读取设置](development.md#从-node-调用)，得到凭据引用（如 `{from: work-r2}`）或回调绑定名。

受信调用方用插件的 `settings.id`、配置名 `profile` 和字段名 `field` 匹配 `allow` 中的同一条记录。用插件标识而非命令挂载名；身份不能由业务请求自报。

- 需要凭据或普通值时，用 `@just-run/settings` 的 `createProviderReader` 调用内置或已注册的提供方。
- 要把业务数据交给选定的全局动作时，用同一包的 [`bindSettingsCallback`](#绑定稍后调用的动作) 取得回调。

从用户主目录的 `.config/jr/settings/.providers.yaml` 读取授权表。`home` 须为本机绝对路径；只注册可信实现，授权表不会隔离其代码。

## 用隔离目录试跑

示例只用本地演示数据。把完整发行版的 `plugins/settings/index.mjs` 复制到临时工作目录，在那里运行脚本。

另建空目录作为 `home`，用其绝对路径替换命令中的尖括号及其内容。配置路径均相对这个隔离目录，按需创建父目录。

将下面的授权表保存到 `.config/jr/settings/.providers.yaml`。该文件须为普通 UTF-8 文件，路径只能经过普通目录。

```yaml
providers:
  work-r2:
    use: env
    with: {accessKeyId: DEMO_ACCESS_KEY, secretAccessKey: DEMO_SECRET_KEY}
    allow:
      - {plugin: '@demo/archive', profile: work, field: credentials}
  retryPolicy:
    use: policy
    with: {retries: 2}
    allow:
      - {plugin: '@demo/worker', profile: default, field: retries}
```

再把以下引用保存为 `.config/jr/settings/@demo/archive/profiles/work.yaml`：

```yaml
credentials: {from: work-r2}
```

### 验证授权与拒绝

把以下 JavaScript 保存为 `index.mjs` 同目录下的 `demo-providers.mjs`，用 `node ./demo-providers.mjs "<隔离用户目录的绝对路径>"` 运行：

```js
import { join } from 'node:path';
import { createProviderReader, createSettings } from './index.mjs';
const home = process.argv[2];
if (!home) throw Error('请传入隔离用户目录');
const read = createProviderReader({
  home,
  env: { DEMO_ACCESS_KEY: 'example-id', DEMO_SECRET_KEY: 'example-secret' },
});
const plugin = '@demo/archive';
const profile = 'work';
const settings = createSettings({
  id: plugin, fields: { credentials: { secret: true } },
}, { home, profile, cwd: home, jrHome: join(home, 'jr'), env: {} });
const { values } = await settings.resolve('credentials');
if (!values.credentials) throw Error('未配置凭据引用');
const credentials = await read({
  plugin, profile, field: 'credentials', from: values.credentials.from,
});
if (!credentials.accessKeyId || !credentials.secretAccessKey) throw Error('凭据不完整');
console.log('授权读取成功');
// 只把 credentials 交给受信消费者，不打印或保存。
```

预期只输出 `授权读取成功`。

验证拒绝分支时，只在 `await read(...)` 的参数对象中将 `plugin, profile, field:` 改为 `plugin, profile: 'default', field:`。
保留 `work` 配置和原授权表，重跑应因授权不匹配失败。

**实际接入时**：`home` 默认当前用户主目录，`env` 默认进程环境；调用 `read` 时省略 `profile` 等同 `default`。

`env` 也支持 `with: {name: DEMO_VARIABLE}`，返回该环境变量的字符串；双变量写法返回 `{accessKeyId, secretAccessKey}`，变量缺失则失败；是否允许空值由消费方校验。

## 为普通值接入提供方

如果取值策略由装配端提供，可注册同名函数。下面的 `demo-retries.mjs` 优先使用已解析设置（包括显式的 `0`），缺值时才调用 `retryPolicy`。

运行 `node demo-retries.mjs "<隔离用户目录的绝对路径>"`，成功时无输出。脚本断言缺值时取得 `2`，同批两次读取只调用一次提供方。

```js
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createProviderReader, createSettings } from './index.mjs';
const home = process.argv[2];
if (!home) throw Error('请传入隔离用户目录');
const plugin = '@demo/worker';
const settings = createSettings({
  id: plugin, fields: { retries: { type: 'integer', minimum: 0, maximum: 3 } },
}, { home, jrHome: join(home, 'jr'), cwd: home, env: {} });
const valid = value => Number.isInteger(value) && value >= 0 && value <= 3;
let calls = 0;
const read = createProviderReader({ home, providers: {
  policy(options) {
    calls++;
    if (!valid(options.retries)) throw Error('重试策略参数无效');
    return options.retries;
  },
} });
function batch(explicit) {
  let value;
  return () => value ??= (async () => {
    const { values } = await settings.resolve(explicit);
    if (values.retries !== undefined) return values.retries;
    const retries = await read({ plugin, field: 'retries', from: 'retryPolicy' });
    if (!valid(retries)) throw Error('取值策略须返回 0–3 的整数');
    return retries;
  })();
}
assert.equal(await batch({ retries: 0 })(), 0);
assert.equal(calls, 0);
const retries = batch({});
assert.deepEqual(await Promise.all([retries(), retries()]), [2, 2]);
assert.equal(calls, 1);
```

### 选择取值函数与复用范围

受信装配方可注册同步或异步函数。上例的 `use: policy` 选择已注册的同名函数；`with` 对象作为第一个参数，第二个参数为可选 AbortSignal。实现校验参数，消费方校验结果。

内置 `env` 不能被同名注册覆盖。取消、未授权、配置无效、实现缺失或抛错均失败，不回退；诊断不包含绑定内容或提供方错误。取消不能强制停止忽略 signal 的实现。

读取器本身不缓存值。上例的 `batch` 显式复用同一 Promise，包括失败结果。这是调用方的批次策略，与[设置请求的取值时机](requests.md#何时重新取值)相互独立。

## 绑定稍后调用的动作

从 [`@just-run/settings`](development.md#从-node-调用) 导入 `bindSettingsCallback`。它同步读取 `.providers.yaml`，核对授权，返回动作名 `name` 和异步 `call(input, signal)`。

- **绑定**：`use: action` 只用于回调，不能提供普通值或凭据。`with` 只填 `action`，值为全局项目可调用的本地动作名，不带 `$`。
  例如 `messenger.send` 选直接依赖 `messenger` 公开的 `send`，无需全局项目再次导出。
- **加载**：调用时才从全局项目选择动作。全局根须为本机绝对路径，依次取 `jrHome`、`env.JR_HOME`、`<home>/.jr`。修改绑定或授权后须重新装配。
- **本地限制**：目标或其组合内的动作命中声明处的 `deployment` 时，拒绝装配，不改用同名本地模块。无关动作的部署不影响调用。
- **传参**：只传 JSON 数据。目标槽位中出现动作表达式或回调占位时拒绝调用，避免借此装配其他全局动作。槽位之外的同名键仍是普通数据。

### 在本地试跑回调

本例用独立的本地动作。若隔离目录中已有其他示例的 `jr/jr.yaml`，请另用空目录，避免覆盖已有项目。

在已[安装 `@just-run/settings`](development.md#改用-node-包交付) 的临时项目中运行脚本。
在隔离用户目录的 `.config/jr/settings/.providers.yaml` 中写入（若已跑过前例，合并到同一个 `providers` 映射）：

```yaml
providers:
  message-route:
    use: action
    with: {action: accept}
    allow:
      - {plugin: '@demo/worker', profile: default, field: via}
```

在同一隔离用户目录建立 `jr/jr.yaml` 和同级的 `accept.mjs`：

```yaml
exports:
  actions:
    accept: ./accept.mjs
```

```js
export default message => message === "hello";
```

### 核对回调结果

将以下脚本保存为临时项目根目录下的 `demo-callback.mjs`。运行 `node demo-callback.mjs "<隔离用户目录的绝对路径>"`，预期输出 `accept true`：

```js
import { join } from 'node:path';
import { bindSettingsCallback } from '@just-run/settings';
const home = process.argv[2];
if (!home) throw Error('请传入隔离用户目录');
const callback = bindSettingsCallback(
  { plugin: '@demo/worker', field: 'via', from: 'message-route' },
  { home, jrHome: join(home, 'jr'), schema: { type: 'string' }, resultSchema: { type: 'boolean' } },
);
console.log(callback.name, await callback.call('hello'));
```

调用前分别检查调用方和目标的输入契约，返回前分别检查目标和调用方的返回契约。调用方可省略 `schema` 或 `resultSchema`，但实参和结果仍须是 JSON，且仍受目标契约约束。

只授权可信动作：动作自己的实现和声明的组合不受绑定授权表沙箱限制。

### 处理回调错误

绑定缺失、配置损坏或授权不匹配时，装配同步报错。调用失败时，按 `error.code` 区分处理；两者均不回退到其他设置或动作，诊断不包含绑定内容、输入、输出或底层异常。

| 调用错误码 | 应检查或采取的行动 |
| --- | --- |
| `configuration` | 检查全局 JR 项目、目标的本地绑定、依赖和声明。 |
| `nested-input` | 从实参槽位移除调用表达式，改传业务数据。 |
| `caller-schema` | 修正装配时提供的 `schema` 或 `resultSchema`。 |
| `caller-input` / `caller-result` | 核对调用方约定的实参或返回值。 |
| `target-input` / `target-result` | 核对目标动作声明的输入或输出契约。 |
| `target-failed` | 检查目标实现和运行环境。 |
| `unconfirmed` | 核对目标侧是否已执行，不要直接重试。 |
| `aborted` | 停止等待；取消若发生在动作开始后，不表示副作用已撤销。 |

`call(input, signal)` 将取消传给运行时。已取消的调用不会启动动作，运行中取消会使调用以 `AbortError` 拒绝，丢弃晚到的结果。动作需自行响应取消；运行时继续收尾，不会强制终止忽略信号的实现。
