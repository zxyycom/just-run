# 开发插件设置

面向插件作者：声明字段、接入 Node，再按需改挂命令。使用已有插件管理设置，见[使用指南](README.md)。

## 声明插件设置

插件作者在提供方的 [`jr.yaml`](../../docs/projects/manifest.md#公开入口与依赖) 顶层声明一次 `settings`。管理命令读取公开声明，不调用业务模块。业务入口需要默认设置时[显式读取](#从-node-调用)，声明本身不向动作或命令注入参数。

下面的 `image` 是演示插件，不是 Image Kit。先准备两个空目录：一个用于存放项目，一个用作临时用户目录。

将本次终端的用户主目录（Linux/macOS 的 `HOME`，Windows 的 `USERPROFILE`）指向临时用户目录，`JR_HOME` 指向其中单独的 `jr/`，都用绝对路径。

若使用已安装的命令，先确认在这个环境里仍可运行 `global-jr check`。

在空项目目录下创建 `image-demo/`，放入三个文件。先写 `jr.yaml`：

```yaml
name: image-demo
version: 1.0.0
settings: ./options.json#/settings
exports:
  cli:
    image: {call: ./image.mjs}
```

清单和 Node 共用 `options.json`：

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

### 确认设置可以被发现

`image.mjs` 只需一个示例入口：

```js
export default function image() { return "ok"; }
```

在 `image-demo/` 运行 `global-jr settings list --project .`，应看到 `names` 含 `image`、`id` 为 `@demo/image`、版本为 `1.0.0`。

接着回到使用指南[试一次目录覆盖](README.md#先试一次目录覆盖)，无需先完成本页后续步骤。

此时 `jr image` 仍只返回 `ok`：它没有读取任何设置。要在业务代码里看见生效值，继续[从 Node 调用](#从-node-调用)。

### 选择字段声明

- `id` 使用稳定包名或 `@作用域/包名`。清单省略时，从提供方项目的 `package.json` 取 `name`；直接调用 Node 时传入含 `id` 的声明。
- [打包](../../docs/distribution/package.md)时带上清单和引用文件，版本可写 `version: ./package.json#/version`。
- `fields` 和 `schema` 二选一。`fields` 中的字符串、数字、布尔值同时表示类型和默认值；数字按 `number` 处理。要限定整数或描述数组、对象，用字段 Schema。
- 字段默认自用。按上例在顶层字段标 `shared: true`，或在完整 `schema` 旁声明 `"shared": ["python"]`。各插件保留自己的默认值。共用与环境变量映射彼此独立，均受 `sources` 限制。凭据字段只能自用。
- 完整的 `schema` 可内联或引用项目内的 JSON/YAML。根对象用 `properties` 明列字段，禁止额外字段。
- 字段可用 `$ref` 引用本地 `#/$defs/…` 或 `#/definitions/…` 的非递归定义。只取顶层字段的 `default`。可合并对象的必填项和跨字段条件留到合并后检查，数组元素须一次填全。
- 在 `settings` 下用 `sources` 按顶层字段限制来源，如 `{"quality":["user","directory","explicit"]}`。可选三种文件层、`env` 和 `explicit`。
- 用 `env` 映射允许环境来源的普通字段，如 `{"format":"DEMO_FORMAT"}`。不要映射凭据变量。硬限制和授权仍由业务方检查。
- 凭据字段用 `fields` 简写 `{"credentials":{"secret":true}}`，或在 `schema` 旁声明 `"secrets":["credentials"]`，字段须兼容只含非空字符串 `from` 的对象。禁止为凭据字段声明默认值或示例，顶层示例也不能包含它。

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
global-jr settings list --project .
global-jr settings get picture --project .
global-jr settings explain picture --project .
```

挂载名换成了 `picture`，标识和版本不变。若前面在用户层设了 90，这里仍是 90、来源 `user`，因为新工作目录没有目录覆盖。

直接把[公开命令树挂为根命令](../../docs/projects/commands.md#组合已有命令)时，挂载名指向提供方的设置声明。若只挂为子命令，根命令仍用自身项目的声明。两种写法都不会改写业务代码传给 `createSettings` 的声明。

## 从 Node 调用

沿用[示例项目](#声明插件设置)的 `options.json`。完整发行版根目录是 `global-jr check` 返回的 `readme` 所在目录。

将发行版的 `plugins/settings/index.mjs` 复制到 `image-demo/` 并保留文件名，无需安装依赖。

将以下代码存为 `read.mjs`：

```js
import { createSettings } from "./index.mjs";
import options from "./options.json" with { type: "json" };

const settings = createSettings(options.settings);
const { values, sources } = await settings.resolve();
console.log(values.quality, sources.quality);
```

在 `image-demo/` 运行 `node read.mjs`，用同目录的 `global-jr settings explain @demo/image --project .` 对照值和来源。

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

将导入名从 `"./index.mjs"` 改为 `"@just-run/settings"`，按用途选择来源：

- **按锁恢复或交付应用**：在具名项目的 `package.json` 中将 `dependencies` 下的 `@just-run/settings` 设为随版 `packages/settings/package.json` 的精确版本。
- **仅在本机试用**：把路径换成完整发行版中的实际目录，运行 `pnpm add file:/path/to/jr/packages/settings`，让 pnpm 同时安装运行依赖。这个来源依赖本机 JR 目录，不能用于离线应用打包。

按锁交付时，首次运行 `global-jr install --project .`，保留[锁和随版包来源](../../docs/installation/dependencies.md#pnpm-与工作区)。已有锁时按锁恢复。

分发插件也用精确版本，通过完整 JR [接入本地插件包](../../docs/installation/dependencies.md#直接使用源码和包)时由安装命令准备来源。

### 按字段读取与覆盖

只检查声明时，调用 `validateSettingsDeclaration(declaration)`。先将外置 Schema 读成对象。声明无效时抛错，校验过程不读取用户配置。

`createSettings` 接收同样的声明对象。第二个参数指定读取环境：`cwd` 选目录层，`home` 选用户主目录，`profile` 选[命名配置](README.md#选择设置层和命名配置)。

`env` 默认取进程环境。全局根依次取 `jrHome`、`env.JR_HOME`、`<home>/.jr`。相对路径按 `cwd` 解析；[受限字段](README.md#选择设置层和命名配置)和[设置请求](requests.md#放置和执行规则)有绝对路径要求。

`resolve()` 读取全部字段，`resolve("quality")` 或 `resolve(["quality", "format"])` 只返回所选字段的值和来源。

显式参数只覆盖本次调用，如 `resolve({ quality: 95 })` 或 `resolve("quality", { quality: 95 })`。字段须允许 `explicit` 来源；上例的 `python` 只允许全局层、用户层和环境变量，显式传入会报错。

需要[运行 JR 计算默认值](requests.md)时用异步入口；`resolveSync` 在遇到待取请求时会报错。

要让设置选择稍后调用的动作，见[绑定回调](providers.md#绑定稍后调用的动作)。

管理共用设置时，改用同一模块的 `createSharedSettings([options.settings], context)`。它接收声明数组，`context` 不含 `profile`。管理接口相同，如 `await shared.unset("user", "python")`。
