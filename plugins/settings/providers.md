# 受信设置提供方

`createProviderReader` 供受信执行端在确实需要值时调用。查看和检查设置不会执行提供方；`createSettings(...).resolve()` 可以[按需生成普通默认值](./requests.md)，但返回凭据引用和回调绑定名，不读取凭据或调用这些回调。选择中的插件、profile 和字段必须由受信装配端确定，不能信任请求自报身份。执行提供方代码需要信任其实现，授权表不是进程沙箱。

## 用隔离目录试跑

将随 JR 交付的 Settings `index.mjs` 复制到临时工作目录。另建隔离用户目录，把下面的 YAML 保存为其中的 `.config/jr/settings/.providers.yaml`。绑定只从指定的本机绝对用户目录读取；路径须经过普通目录，文件须为普通 UTF-8 YAML 文件。配置不执行脚本。

```yaml
providers:
  work-r2:
    use: env
    with: {accessKeyId: DEMO_ACCESS_KEY, secretAccessKey: DEMO_SECRET_KEY}
    allow:
      - {plugin: '@just-run/object-store', profile: work, field: credentials}
  retryPolicy:
    use: policy
    with: {retries: 2}
    allow:
      - {plugin: '@demo/worker', profile: default, field: retries}
```

把 JavaScript 保存为 `index.mjs` 同目录下的 `demo-providers.mjs`，用 `node ./demo-providers.mjs <隔离用户目录的绝对路径>` 运行：

```js
import { createProviderReader } from './index.mjs';
const home = process.argv[2];
if (!home) throw Error('请传入隔离用户目录');
const read = createProviderReader({
  home,
  env: { DEMO_ACCESS_KEY: 'example-id', DEMO_SECRET_KEY: 'example-secret' },
});
const credentials = await read({
  plugin: '@just-run/object-store', profile: 'work', field: 'credentials', from: 'work-r2',
});
// 仅交给受信消费者；不要输出或保存 credentials。
```

`home` 默认当前用户主目录，`env` 默认进程环境；省略 profile 等同 `default`，授权须同时匹配三项。`env` 也支持 `with: {name: DEMO_VARIABLE}`，返回该环境变量的字符串；上例返回 `{accessKeyId, secretAccessKey}`，变量缺失则失败；是否允许空值由消费方校验。

## 为普通值接入提供方

普通值的优先级由受信入口确定，不让业务设置选择任意代码。下面另存为 `demo-retries.mjs`，按相同方式传入用户目录。它优先用 Settings 解析出的值（包括显式的 `0`），只在缺值且实际消费时取值。同批成功和失败都复用同一 Promise，结果预期为 `2`，并只调用一次提供方。

```js
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createProviderReader, createSettings } from './index.mjs';
const home = process.argv[2];
if (!home) throw Error('请传入隔离用户目录');
const plugin = '@demo/worker';
const settings = createSettings({
  id: plugin, fields: { retries: { type: 'integer', minimum: 0, maximum: 3 } },
}, { home, jrHome: join(home, 'jr'), env: {} });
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

受信装配方可注册同步或异步函数。上例的 `use: policy` 选择已注册的同名函数；`with` 对象作为第一个参数，第二个参数为可选 AbortSignal。实现校验参数，消费方校验结果。内置 `env` 不能被同名注册覆盖。取消、未授权、配置无效、实现缺失或抛错均失败，不回退；诊断不包含绑定内容或提供方错误。取消不能强制停止忽略 signal 的实现。

读取器不缓存值。是否在一批操作内复用取值结果由消费方决定，凭据在下一批重新获取。

## 绑定稍后调用的动作

受信装配端可用 `bindSettingsCallback` 把设置字符串选择的提供方绑定为回调。它同步读取 `.providers.yaml`，核对插件、profile 和字段授权，返回不带 `$` 的 `name` 和异步 `call(input, signal)`。装配不加载全局项目或动作；修改绑定或授权后须重新装配才能采用新配置。

实际调用在指定 `jrHome`（或 `env.JR_HOME`，默认用户目录下的 `.jr`）的全局项目中选择公开的本地动作。实参是 JSON 数据；如果在目标声明的槽位中加入动作表达式或回调占位，则拒绝调用，不能借此装配另一个全局动作。槽位之外的同名键仍是普通数据。

例如在上述隔离用户目录的 `.providers.yaml` 中加入：

```yaml
providers:
  message-route:
    use: action
    with: {action: messenger.send}
    allow:
      - {plugin: '@demo/worker', profile: default, field: via}
  refresh-route:
    use: action
    with: {action: policy.refresh}
    allow:
      - {plugin: '@demo/worker', profile: default, field: refresh}
```

受信入口根据已确认的消费身份和设置字段值绑定，不接受请求自报的身份：

```js
import { join } from 'node:path';
import { bindSettingsCallback } from './index.mjs';
const home = process.argv[2];
if (!home) throw Error('请传入隔离用户目录');
const jrHome = join(home, 'jr');
const callback = bindSettingsCallback(
  { plugin: '@demo/worker', field: 'via', from: 'message-route' },
  { home, jrHome, schema: { type: 'string' }, resultSchema: { type: 'boolean' } },
);
// 等到业务真正需要发送时才调用。全局 messenger.send 须符合双方契约。
const accepted = await callback.call('hello');
```

`use: action` 只用于回调，`with` 只填写 `action`；普通或凭据提供方不能使用动作绑定。调用前分别检查调用方和目标的输入契约，返回前分别检查目标和调用方的返回契约。调用方可省略 `schema` 或 `resultSchema`，但实参和结果仍须是 JSON，且仍受目标契约约束。只授权可信动作：动作自己的实现和声明的组合不受绑定授权表沙箱限制。

### 处理回调错误

绑定缺失、配置损坏或授权不匹配时，装配同步报错。调用失败时，按 `error.code` 区分处理；两者均不回退到其他设置或动作，诊断不包含绑定内容、输入、输出或底层异常。

| 调用错误码 | 应检查或采取的行动 |
| --- | --- |
| `configuration` | 检查全局 JR 项目、目标的公开本地绑定、依赖和声明。 |
| `nested-input` | 从实参槽位移除调用表达式，改传业务数据。 |
| `caller-schema` | 修正装配时提供的 `schema` 或 `resultSchema`。 |
| `caller-input` / `caller-result` | 核对调用方约定的实参或返回值。 |
| `target-input` / `target-result` | 核对目标动作声明的输入或输出契约。 |
| `target-failed` | 检查目标实现和运行环境。 |
| `unconfirmed` | 核对目标侧是否已执行，不要直接重试。 |
| `aborted` | 停止等待；取消若发生在动作开始后，不表示副作用已撤销。 |

`call(input, signal)` 将取消传给运行时。已取消的调用不会启动动作，运行中取消会使调用以 `AbortError` 拒绝，丢弃晚到的结果。动作需自行响应取消；运行时继续收尾，不会强制终止忽略信号的实现。
