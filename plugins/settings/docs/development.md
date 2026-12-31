# 开发插件设置

在清单中[声明字段](#声明插件设置)，让管理命令能发现设置。在需要用户偏好的入口[读取生效值](#从-node-调用)，再交给业务函数。配置已有插件见[使用指南](../README.md)。

## 什么时候需要 Settings

当用户需要保存、查看或撤销偏好时，接入 Settings。以图片质量为例，先确定调用方省略 `quality` 时应该用哪个值：

- **始终用 80**：在函数参数中写 `quality = 80`，或由调用方传入固定值。
- **按这批图片的约定处理**：批处理入口从指定文件或上一步的结果取值，作为普通参数传入。
- **沿用用户偏好**：由提供这项用法的入口读取 Settings，把生效值交给图片处理函数。命令和 Node 入口可以共用同一份设置声明。

前两种用法只需普通参数。若动作本身需要校验输入，使用[动作契约](../../actions/docs/contracts.md#动作字段)。

## 声明插件设置

管理命令读取提供方 [`jr.yaml`](../../../docs/composition/manifest.md#公开入口与依赖) 顶层的 `settings`，无需加载业务模块。试用时先隔离环境：

1. 准备两个空目录，分别用作项目目录和临时用户目录。
2. 仅在本次终端把 `HOME`（Windows 用 `USERPROFILE`）指向临时用户目录，把 `JR_HOME` 指向其中的 `jr/`。都用绝对路径。
3. 确认 `global-jr check` 仍可运行。在项目目录下创建 `image-demo/`，放入以下三个文件。

### 让清单和命令共用声明

`jr.yaml` 引用字段声明并提供演示命令：

```yaml
name: image-demo
version: 1.0.0
settings: ./options.json#/settings
exports:
  cli:
    image: {call: ./image.mjs}
```

`options.json` 供清单和 Node 共用：

```json
{
  "settings": {
    "id": "@demo/image",
    "fields": {
      "python": {"type": "string", "shared": true},
      "quality": {"type": "integer", "default": 80, "minimum": 1, "maximum": 100, "description": "图片质量"},
      "format": "webp",
      "autoRotate": true
    },
    "sources": {"python": ["global", "user", "env"]},
    "env": {"python": "DEMO_PYTHON"}
  }
}
```

`image.mjs` 先返回固定结果：

```js
export default function image() { return "ok"; }
```

### 确认设置可以被发现

在 `image-demo/` 运行 `global-jr settings list --in .`，应看到 `names` 含 `image`、`id` 为 `@demo/image`、版本为 `1.0.0`。
此时 `jr image` 仍只返回 `ok`：发现声明不会自动把值传给命令。

管理设置可直接[试一次目录覆盖](../README.md#先试一次目录覆盖)。要让命令使用设置，继续[从 Node 调用](#从-node-调用)。

### 选择字段声明

- `id` 使用稳定的包名或 `@作用域/包名`，如 `@demo/image`。按 [JR 包名规则](../../paths/README.md#检查包名)，不能填路径 `../image` 或带版本的 `image@1`。
  清单省略时，从提供方项目的 `package.json` 取 `name`；直接调用 Node 时传入含 `id` 的声明。
- [打包](../../build/docs/package.md)时带上清单和引用文件，版本可写 `version: ./package.json#/version`。
- `fields` 和 `schema` 二选一。`fields` 中的字符串、数字、布尔值同时表示类型和默认值；数字按 `number` 处理。要限定整数或描述数组、对象，用字段 Schema。
- 字段默认自用。按上例在顶层字段标 `shared: true`，或在完整 `schema` 旁声明 `"shared": ["python"]`。各插件保留自己的默认值。共用与环境变量映射彼此独立，均受 `sources` 限制。凭据字段只能自用。
- 完整的 `schema` 可内联或引用项目内的 JSON/YAML。根对象用 `properties` 明列字段，禁止额外字段。
- 字段可用 `$ref` 引用本地 `#/$defs/…` 或 `#/definitions/…` 的非递归定义。只取顶层字段的 `default`。可合并对象的必填项和跨字段条件留到合并后检查，数组元素须一次填全。
- 在 `settings` 下用 `sources` 按顶层字段限制来源，如 `{"quality":["user","directory","explicit"]}`。可选三种文件层、`env` 和 `explicit`。
- 用 `env` 映射允许环境来源的普通字段，如 `{"format":"DEMO_FORMAT"}`。不要映射凭据变量。硬限制和授权仍由业务方检查。
- 凭据字段用 `fields` 简写 `{"credentials":{"secret":true}}`，或在 `schema` 旁声明 `"secrets":["credentials"]`。
  字段须兼容只含非空字符串 `from` 的对象。禁止为凭据字段声明默认值或示例，顶层示例也不能包含它。

### 在另一个项目改挂命令

在 `image-demo/` 的相邻空目录创建 `jr.yaml`：

```yaml
plugins:
  kit: ../image-demo/jr.yaml
exports:
  cli:
    picture: kit#cli/image
```

在新目录运行：

```sh
global-jr settings list --in .
global-jr settings get picture --in .
global-jr settings explain picture --in .
```

挂载名换成了 `picture`，标识和版本不变。若前面在用户层设了 90，这里仍是 90、来源 `user`，因为新工作目录没有目录覆盖。

直接把[公开命令树挂为根命令](../../../docs/composition/commands.md#组合已有命令)时，挂载名指向提供方的设置声明。若只挂为子命令，根命令仍用自身项目的声明。两种写法都不会改写业务代码传给 `createSettings` 的声明。

## 从 Node 调用

需要[取值请求](requests.md)或[授权回调](providers.md#绑定稍后调用的动作)时，用主入口或 `/explicit`。两者都能读写、预检设置，区别在于谁负责执行动作。只使用受信的设置目录和执行端。

| 需要的结果 | 从同一个 Node 包导入 |
| --- | --- |
| 默认用受信全局项目的本地动作，也可替换执行函数 | `@just-run/settings` |
| 只用调用方[显式提供的执行端](#显式提供执行端)，不引入默认动作加载器 | `@just-run/settings/explicit` |
| 合并普通值，可[按字段提供默认值函数](#不用-jr-动作取值)，不解释 JR 请求 | `@just-run/settings/layers` |
| 只用 `validateSettingsDeclaration` 校验声明，不读取用户配置 | `@just-run/settings/schema` |

### 用独立文件读取设置

使用完整 JR 发行版时，在 `global-jr check` 返回的 `readme` 所在目录找到 `plugins/settings/index.mjs`，复制到 `image-demo/`。这个独立文件提供主入口，子入口请[按包安装](#改用-node-包交付)。

沿用[示例项目](#声明插件设置)的 `options.json`，用以下内容替换 `image.mjs`：

```js
import { createSettings } from "./index.mjs";
import options from "./options.json" with { type: "json" };

const settings = createSettings(options.settings);
export default async function image() {
  const { values, sources } = await settings.resolve("quality");
  return `${values.quality} ${sources.quality}`;
}
```

在 `image-demo/` 运行 `jr image`，对照 `global-jr settings explain @demo/image --in .` 的值和来源。

只试过目录覆盖并已撤销时应输出 `80 default`；按模板填了 90 则输出 `90 user`。

### 改用 Node 包交付

独立 Node 应用按[取件指南](../../../docs/composition/node-modules.md)锁定发行附件，从 `@just-run/settings` 导入。只有复用完整 JR 的随版包时，才按以下步骤安装：

1. 在项目的 `package.json` 中填写 `name`，将 `@just-run/settings` 写进 `dependencies`。使用完整发行版中 `packages/settings/package.json` 标明的精确版本。
2. 准备 pnpm 11.9.0 和 tar，在项目根目录运行 `global-jr install --in .`，保留[锁和随版包来源](../../install/docs/dependencies.md#复用随版包)。已有锁时按锁恢复。
3. 将导入名从 `"./index.mjs"` 改为 `"@just-run/settings"`。

随版包还依赖 `ajv` 和 `yaml`，请按包安装。分发插件也用精确版本，由完整 JR 在[接入本地插件包](../../install/docs/dependencies.md#直接使用源码和包)时准备来源。

若直接[消费源码](../../../docs/development/setup.md#单独消费源码入口)，默认执行端需要 Settings 的可选依赖 `@just-run/local` 和 `@just-run/execution`。还要让 `@just-run/dsl/request` 能解析 `@just-run/execution`。
升级旧项目时按[源码迁移说明](../../../docs/releases/upgrade.md#更新源码导入和参数)更新导入、依赖和锁。

### 按字段读取与覆盖

只检查声明时，从 `@just-run/settings/schema` 导入并调用 `validateSettingsDeclaration(declaration)`。先将外置 Schema 读成对象。声明无效时抛错。

`createSettings` 接收含 `id` 的声明对象。第二个参数指定读取环境：`cwd` 选目录层，`home` 选用户主目录，`profile` 选[命名配置](../README.md#选择设置层和命名配置)。

`env` 默认取进程环境。全局根依次取 `jrHome`、`env.JR_HOME`、`<home>/.jr`。相对路径按 `cwd` 解析；[受限字段](../README.md#选择设置层和命名配置)和[设置请求](requests.md#放置和执行规则)有绝对路径要求。

`resolve()` 读取全部字段，`resolve("quality")` 或 `resolve(["quality", "format"])` 只返回所选字段的值和来源。
嵌套对象的子字段来源用 JSON Pointer 表示，如 `sources["/output/width"]`。

显式参数只覆盖本次调用，如 `resolve({ quality: 95 })` 或 `resolve("quality", { quality: 95 })`。
字段须允许 `explicit` 来源。上例的 `python` 只允许全局层、用户层和环境变量，显式传入会报错。

有待取请求时，`inspect()` 列出来源，`resolveSync()` 报错。`resolve()` 只执行可能影响结果的请求。缺少执行端或取值失败时不会改用低层值。

管理共用设置时，用同一模块的 `createSharedSettings([options.settings], context)` 创建 `shared`。
它接收声明数组，`context` 不含 `profile`。管理接口相同，如 `await shared.unset("user", "python")`。

### 显式提供执行端

`@just-run/settings/explicit` 与主入口导出相同的函数和类型。两者都接受第三个参数，按用途分别传入：

- `createSettings(declaration, context, run)` 和 `createSharedSettings(declarations, context, run)` 接受 [`RunSettingsRequest`](requests.md#自行执行取值请求)。
- `bindSettingsCallback(selection, context, call)` 接受 [`CallSettingsAction`](providers.md#自行调用回调目标)。

**省略执行函数时**，主入口按需调用全局动作。`/explicit` 仍可读普通值、预检请求、绑定已授权回调；直到 `resolve()` 需要执行请求或 `call()` 要调用目标时，才报缺少相应的执行端。

宿主已有绑定时，用 `/explicit` 可避免导入 Local 和 Execution。只传 `jrHome` 是选目录；要沿用宿主的绑定、额度和取消，执行函数须接到宿主已核准的调用上。

### 不用 JR 动作取值

`/layers` 不读取 `.jr/`，也不识别内联动作。文件中的对象只按普通字段校验，例如字符串字段里的 `{$findPython: {}}` 会报类型错误。

`/layers` 的 `createSettings` 第三个参数是字段名到函数的映射。函数不接收其他字段，返回该字段的值或 Promise。例如在隔离的空设置目录中运行：

```js
import { createSettings } from "@just-run/settings/layers";

const settings = createSettings({
  id: "@demo/image",
  fields: { quality: { type: "integer", maximum: 100 } },
}, {}, { quality: async () => 85 });

console.log((await settings.resolve("quality", { quality: 0 })).values.quality); // 0，不调用函数
console.log((await settings.resolve("quality")).values.quality); // 85，来源为 default
```

只有所需字段完全缺值时才调用，包括声明中也没有 `default`。每次需要时重新调用，结果仍须通过声明校验。不能为凭据字段注册函数。
`inspect()` 和不指定层的 `check()` 在 `defaults` 中列出待取字段名，不调用函数。此时 `check()` 返回 `ok: false`，`resolveSync()` 报错。
