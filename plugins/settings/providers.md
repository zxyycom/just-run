# 受信设置提供方

`createProviderReader` 供受信执行端在确实需要值时调用；`createSettings(...).resolve()`、查看和检查设置只返回引用，不调用提供方。选择中的插件、profile 和字段必须由受信装配端确定，不能信任请求自报身份。执行提供方代码需要信任其实现，授权表不是进程沙箱。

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
