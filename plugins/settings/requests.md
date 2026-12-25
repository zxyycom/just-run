# 用 JR 请求生成默认值

如果值已经确定，直接[填写普通设置](README.md#从模板开始)。需要计算时，把一次 `run` 放在全局层或用户层，让动作返回设置对象。**只使用受信的设置目录和全局项目**：读取值可能在本机执行代码。

## 让图片插件按需读取策略

在临时工作目录复制完整 JR 随附的 `plugins/settings/index.mjs`。另建隔离用户目录，并选定其中的 `jr/` 作为全局项目。本例只执行返回常量的本地动作。

在隔离用户目录的 `jr/jr.yaml` 中公开动作：

```yaml
exports:
  actions:
    defaults: ./policy.mjs
```

在同目录创建 `policy.mjs`：

```js
export default () => ({ quality: 85, format: "webp" });
```

在隔离用户目录创建 `.config/jr/settings/@demo/image/settings.jr/policy.yaml`：

```yaml
provides: [quality, format]
run:
  $defaults: {}
```

将下列脚本保存为 `read.mjs`，与 `index.mjs` 放在一起，运行 `node read.mjs <隔离用户目录的绝对路径>`：

```js
import { join } from "node:path";
import { createSettings } from "./index.mjs";

const home = process.argv[2];
if (!home) throw Error("请传入隔离用户目录");
const settings = createSettings({
  id: "@demo/image",
  fields: { quality: 80, format: "png" },
}, { home, jrHome: join(home, "jr"), cwd: home, env: {} });

console.log(settings.inspect("quality").requests); // 候选请求，不执行
console.log((await settings.resolve("quality", { quality: 75 })).values); // 75，不执行
console.log((await settings.resolve(["quality", "format"], { quality: 75 })).values); // 75、webp，执行一次
console.log(JSON.stringify(await settings.resolve("quality"))); // 85，sources.quality 为请求文件路径
```

第二次 `resolve` 执行一次动作，返回本次显式指定的质量 75 和动作给出的格式 `webp`。第三次读取复用动作的原始结果，因此质量是 85。`inspect` 只列出可能影响结果的请求，即使已有可复用的结果也会列出。

## 放置和执行规则

把[设置文件路径](README.md#选择设置层和命名配置)末尾的 `.yaml` 换成 `.jr/`，每份请求保存为目录下的一个 `.yaml` 文件。例如默认配置用 `settings.jr/`，命名配置用 `profiles/work.jr/`，共用字段用 `.shared.jr/`。当前目录层只读静态设置。

- **声明输出**：`provides` 必填，列出可能返回的顶层字段。同目录内每个字段只能由一份请求声明。字段类型和来源限制沿用插件声明。
- **执行请求**：写一个 [`run`](../../docs/execution/requests.md#单次调用)，可附 `defs`。动作由受信入口指定的 `<JR_HOME>/jr.yaml` 解析，只能使用本地动作。根动作返回对象，可省略字段，不能返回未声明的字段。结果可以包含回调绑定名；[凭据与回调](providers.md)由受信端另行取用。
- **合并结果**：同层普通文件优先于请求，缺省字段由低优先级来源补齐。高层已经替换整个值时跳过低层计算，对象仍要合并子字段。跨字段约束可能需要额外读取关联字段。

## 何时重新取值

一次读取中，同一请求命中多个字段也只执行一次。需要不同取值时机的字段应拆成不同请求。

| `load` | 下一次需要该请求时 |
| --- | --- |
| `first`（默认） | 同一 Settings 实例复用该版本最先成功的结果。尚无结果时，并发读取各自计算、各自返回。失败后可重试。 |
| `each` | 重新执行。 |

请求内容改变后，旧计算仍返回给原调用方，但不会填入新版本的缓存。动作可以再次读取同一来源，需有终止条件。只有实际运行的动作才接着当前[动作调用链](../../docs/plugins/binding.md#动作嵌套深度)计层。
