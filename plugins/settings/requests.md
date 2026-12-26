# 用 JR 请求生成默认值

值已确定时直接[填写普通设置](README.md#从模板开始)。

要让策略动作按需生成字段，在全局层或用户层放置一份请求，由插件从 [`@just-run/settings-requests`](development.md#从-node-调用) 导入 `createSettings`。结果在该文件层参与合并，可能覆盖声明的默认值，也可能被更高层的值替换。

**只使用受信的设置目录和全局项目**：`resolve()` 可能执行本机代码。请求直接使用全局项目的动作，不经过[提供方授权表](providers.md)。管理命令只做[预检](README.md#结果不完整时)，不能验证动作是否能运行。

## 让图片插件按需读取策略

在已[安装 `@just-run/settings-requests`](development.md#改用-node-包交付) 的临时项目中运行脚本。另建一个空目录作为脚本的 `home`，下面的清单、动作和请求路径都相对于这个隔离用户目录，按需创建父目录。

脚本显式选择 `<home>/jr/` 为全局项目，不修改当前用户的全局清单。

在隔离用户目录的 `jr/jr.yaml` 中公开动作：

```yaml
exports:
  actions:
    defaults: ./policy.mjs
```

在隔离用户目录的 `jr/policy.mjs` 中写入：

```js
export default () => {
  console.log("policy called");
  return { quality: 85, format: "webp" };
};
```

在隔离用户目录创建 `.config/jr/settings/@demo/image/settings.jr/policy.yaml`：

```yaml
provides: [quality, format]
run:
  $defaults: {}
```

### 核对显式参数和按需执行

在临时项目根目录将下列脚本保存为 `read.mjs`，将路径参数换为实际路径（不含尖括号），再运行 `node read.mjs "<隔离用户目录的绝对路径>"`：

```js
import { join } from "node:path";
import { createSettings } from "@just-run/settings-requests";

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

核对输出：先看到 `policy.yaml` 的候选信息，再看到 `quality: 75`。**`policy called` 应只出现一次**，紧接着才出现同时含 `75` 和 `webp` 的结果。

第一次 `resolve` 只要质量，显式参数已经给足。第二次 `resolve` 执行一次动作，返回本次显式指定的质量 75 和动作给出的格式 `webp`。第三次读取复用动作的原始结果，因此质量是 85。

`inspect` 只列出可能影响结果的请求，即使已有可复用的结果也会列出。

解析失败时检查脚本指定的 `jrHome/jr.yaml`，确认导出了 `defaults`。当前工作目录下同名动作不能替代它。

## 放置和执行规则

把[设置文件路径](README.md#选择设置层和命名配置)末尾的 `.yaml` 换成 `.jr/`，每份请求保存为目录下的一个 `.yaml` 文件。例如默认配置用 `settings.jr/`，命名配置用 `profiles/work.jr/`，共用字段用 `.shared.jr/`。

目录层只支持静态设置。每个请求文件须为普通 UTF-8 文件，最大 1 MiB。

读取全局层请求时全局根须为绝对路径，读取用户层请求时用户主目录须为绝对路径。即使请求放在用户层，执行时也需要绝对路径的全局项目根。

- **声明输出**：`provides` 必填，列出可能返回的顶层字段。同目录内每个字段只能由一份请求声明。字段类型和来源限制沿用插件声明。**不能生成凭据字段**，即使只想返回 `from` 引用也应[填写静态引用](README.md#找到插件和可填字段)。
- **执行请求**：写一个 [`run`](../../docs/execution/requests.md#单次调用)，可附 `defs`。动作由受信入口指定的 `<JR_HOME>/jr.yaml` 解析，只能使用本地动作。
- **检查结果**：根动作返回对象，可省略字段，不能返回未声明的字段。结果可以包含回调绑定名；[凭据与回调](providers.md)由受信端另行取用。
- **合并结果**：同层普通文件优先于请求，缺省字段由低优先级来源补齐。高层已经替换整个值时跳过低层计算，对象仍要合并子字段。跨字段约束可能需要额外读取关联字段。

本例若在隔离用户目录创建 `.config/jr/settings/@demo/image/settings.yaml` 并填入 `quality: 90`，最后一次读取会得到 `90`；第二次仍会为 `format` 执行动作。

可在填值后重跑脚本验证，此时 `inspect("quality").requests` 也会变成 `[]`。要恢复初始输出，移走刚创建的 `settings.yaml` 并重跑。

## 何时重新取值

一次读取中，同一请求命中多个字段也只执行一次。需要不同取值时机的字段应拆成不同请求。

| `load` | 下一次需要该请求时 |
| --- | --- |
| `first`（默认） | 同一 Settings 实例复用该版本最先成功的结果。尚无结果时，并发读取各自计算、各自返回。失败后可重试。 |
| `each` | 重新执行。 |

请求内容改变后，旧计算仍返回给原调用方，但不会填入新版本的缓存。动作可以再次读取同一来源，需有终止条件。只有实际运行的动作才接着当前[动作调用链](../../docs/plugins/binding.md#动作嵌套深度)计层。
