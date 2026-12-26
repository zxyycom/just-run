# 开发插件设置

让管理命令[发现设置](#声明插件设置)，或在业务入口[读取生效值](#从-node-调用)。配置已有插件见[使用指南](README.md)。

## 什么时候需要 Settings

当用户需要保存、查看或撤销偏好时，接入 Settings。以图片质量为例，先确定调用方省略 `quality` 时应该用哪个值：

- **始终用 80**：在函数参数中写 `quality = 80`，或由调用方传入固定值。
- **按这批图片的约定处理**：批处理入口从指定文件或上一步的结果取值，作为普通参数传入。
- **沿用用户偏好**：由提供这项用法的入口读取 Settings，把生效值交给图片处理函数。命令和 Node 入口可以共用同一份设置声明。

前两种用法只需普通参数。若动作本身需要校验输入，使用[动作契约](../../docs/plugins/contracts.md#动作字段)。

## 声明插件设置

管理命令从提供方的 [`jr.yaml`](../../docs/projects/manifest.md#公开入口与依赖) 顶层发现 `settings`，无需加载业务模块。
Node 入口把同一份声明对象传给 `createSettings`，按需读取生效值。

下面用演示插件 `image` 走一遍。先隔离试用环境：

1. 准备两个空目录，分别用作项目目录和临时用户目录。
2. 仅在本次终端把 `HOME`（Windows 用 `USERPROFILE`）指向临时用户目录，把 `JR_HOME` 指向其中的 `jr/`。都用绝对路径。
3. 确认 `global-jr check` 仍可运行。在项目目录下创建 `image-demo/`，放入以下三个文件。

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

管理设置可直接[试一次目录覆盖](README.md#先试一次目录覆盖)。要让命令使用设置，继续[从 Node 调用](#从-node-调用)。

### 选择字段声明

- `id` 使用稳定包名或 `@作用域/包名`。清单省略时，从提供方项目的 `package.json` 取 `name`；直接调用 Node 时传入含 `id` 的声明。
- [打包](../../docs/distribution/package.md)时带上清单和引用文件，版本可写 `version: ./package.json#/version`。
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

直接把[公开命令树挂为根命令](../../docs/projects/commands.md#组合已有命令)时，挂载名指向提供方的设置声明。若只挂为子命令，根命令仍用自身项目的声明。两种写法都不会改写业务代码传给 `createSettings` 的声明。

## 从 Node 调用

直接调用时，`createSettings` 接收含 `id` 的声明对象，无需加载 `jr.yaml`。按入口需要选择：

| 需要的结果 | Node 包 | 完整发行版中的包目录 |
| --- | --- | --- |
| 读写、检查、合并设置，或用[提供方](providers.md)取值 | `@just-run/settings` | `packages/settings/` |
| 还要[运行设置请求](requests.md)或[调用全局动作](providers.md#绑定稍后调用的动作) | `@just-run/settings-requests` | `packages/settings-requests/` |

两种入口共用字段、来源和授权规则，按是否需要执行全局动作分包。
[Image Kit](../extensions/image-kit/actions.mjs) 用基础包同步读取拼版质量，不需要安装 CLI 或执行器。
[对象存储](../extensions/object-store/defaults.ts) 用动态包异步解析目标配置，允许全局请求提供默认值。

完整发行版根目录是 `global-jr check` 返回的 `readme` 所在目录。基础入口另有独立文件，试用时将 `plugins/settings/index.mjs` 复制到 `image-demo/` 即可。动态入口请[按包安装](#改用-node-包交付)。

沿用[示例项目](#声明插件设置)的 `options.json`，将以下代码存为 `read.mjs`：

```js
import { createSettings } from "./index.mjs";
import options from "./options.json" with { type: "json" };

const settings = createSettings(options.settings);
const { values, sources } = await settings.resolve();
console.log(values.quality, sources.quality);
```

在 `image-demo/` 运行 `node read.mjs`，用同目录的 `global-jr settings explain @demo/image --in .` 对照值和来源。

嵌套对象的子字段来源用 JSON Pointer 表示，如 `sources["/output/width"]`。

若只跑了目录覆盖并已撤销，预期输出 `80 default`；按模板填了 90 则输出 `90 user`。

要让 `jr image` 真正使用 `quality`，将 `image.mjs` 改为：

```js
import { createSettings } from "./index.mjs";
import options from "./options.json" with { type: "json" };

const settings = createSettings(options.settings);
export default async function image() {
  const { values } = await settings.resolve("quality");
  return String(values.quality);
}
```

此时 `jr image` 应输出与 `node read.mjs` 第一项相同的数字。

### 改用 Node 包交付

1. 在项目的 `package.json` 中填写 `name`，将所选包写进 `dependencies`。使用上表对应包目录的 `package.json` 标明的精确版本。
2. 在项目根目录运行 `global-jr install --in .`，保留[锁和随版包来源](../../docs/installation/dependencies.md#pnpm-与工作区)。已有锁时按锁恢复。
3. 将导入名从 `"./index.mjs"` 改为所选包名。动态包已内含同版本的设置实现，无需另装基础包。

两个随版包都要安装各自声明的 `ajv` 和 `yaml`，不能只复制包目录里的 `index.mjs`。

分发插件也用精确版本，通过完整 JR [接入本地插件包](../../docs/installation/dependencies.md#直接使用源码和包)时由安装命令准备来源。

若直接[消费源码](../../docs/development/guide.md#单独消费源码入口)，动态取值还要让 `@just-run/dsl/request` 能解析 `@just-run/execution`。
只在 `settings-requests` 下链接执行器不能满足这个 peer 依赖。

### 按字段读取与覆盖

只检查声明时，调用 `validateSettingsDeclaration(declaration)`。先将外置 Schema 读成对象。声明无效时抛错，校验过程不读取用户配置。

`createSettings` 接收同样的声明对象。第二个参数指定读取环境：`cwd` 选目录层，`home` 选用户主目录，`profile` 选[命名配置](README.md#选择设置层和命名配置)。

`env` 默认取进程环境。全局根依次取 `jrHome`、`env.JR_HOME`、`<home>/.jr`。相对路径按 `cwd` 解析；[受限字段](README.md#选择设置层和命名配置)和[设置请求](requests.md#放置和执行规则)有绝对路径要求。

`resolve()` 读取全部字段，`resolve("quality")` 或 `resolve(["quality", "format"])` 只返回所选字段的值和来源。

显式参数只覆盖本次调用，如 `resolve({ quality: 95 })` 或 `resolve("quality", { quality: 95 })`。
字段须允许 `explicit` 来源。上例的 `python` 只允许全局层、用户层和环境变量，显式传入会报错。

有待取请求时，`inspect()` 列出来源，`resolveSync()` 报错。要[运行 JR 计算默认值](requests.md)，从 `@just-run/settings-requests` 导入 `createSettings` 再调用 `resolve()`。

基础包未接入执行端时，`resolve()` 遇到待取请求也会报错，不会改用低层值。若所选字段无需请求（例如已被显式参数覆盖），两种入口都能直接返回结果。

要让设置选择稍后调用的动作，见[绑定回调](providers.md#绑定稍后调用的动作)。

管理共用设置时，用同一模块的 `createSharedSettings([options.settings], context)` 创建 `shared`。
它接收声明数组，`context` 不含 `profile`。管理接口相同，如 `await shared.unset("user", "python")`。
