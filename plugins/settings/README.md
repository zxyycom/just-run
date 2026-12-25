# JR Settings：管理插件设置

用完整 JR 随附的 `global-jr` 查哪些插件声明了设置。只提供动作的插件也能管理设置：

- 当前项目：在含 `jr.yaml` 的目录运行 `global-jr settings list --project .`。
- 全局环境：运行 `global-jr settings list`，后续命令也省略 `--project .`。

每行是一个提供方，列出稳定标识 `id`、版本 `version`、声明来源 `source` 和可用别名 `names`。可以用标识、依赖别名或命令挂载名定位。多个入口引用同一声明只列一次。不同来源占用同一标识时，先在项目中消除冲突，再修改共用这份存储的设置。

下文的 `image` 是[合成示例](#声明插件设置)，请换成查到的名字。只使用受信声明。**普通值会公开显示，不要填写密钥。** 凭据字段只接受全局或用户层的具名引用，如 `credentials: {from: work-r2}`。管理命令只检查和返回引用；需要实际值时，由执行端调用[受信设置提供方](providers.md)并核对授权。

## 共用一个值

例如，项目里有 Image Kit 和 Video Kit，分别挂为 `image` 和 `video`。先查看允许共用的字段，再设置两者共用的 Python。下例用实际解释器路径替换示例路径，假定没有其他覆盖：

```sh
global-jr settings schema --shared --project .
global-jr settings set --shared python /opt/media/bin/python --scope user --project .
global-jr settings set image python /opt/image/bin/python --scope user --project .
global-jr settings explain image --project .
global-jr settings explain video --project .
global-jr settings unset image python --scope user --project .
```

撤销前，图片命令用自己的路径（`user`），视频命令用共用路径（`shared:user`）。撤销后，两者都用共用路径。只有显式声明共用的字段才参与，图片质量仍归图片插件。

用 `--shared` 代替插件名管理各层根目录下的 `.shared.yaml`，不带 `--profile`。`init` 同时生成 `.shared.schema.json`。管理范围取自所选项目或全局环境中的插件声明；同名共用字段的约束或允许来源不兼容时，先核对各方声明。保留其他环境的字段，用对应环境管理它们。`get --shared` 只看共用文件；核对某个插件最终用什么，请对其标识或别名运行 `explain`。

## 从模板开始

先看用户层能填什么，再为该层创建文件：

```sh
global-jr settings schema image --project . --scope user
global-jr settings init image --project . --scope user
```

`schema` 只输出单层 JSON Schema，默认选 `user`。`init` 返回 YAML 路径 `file` 和同目录的 `schemaFile`，任一已存在就拒绝覆盖。已有设置可直接[修改与查询](#修改与查询)。

用支持 YAML Schema 的编辑器打开 `file`。首行关联本地 Schema，离线也能提示字段和范围。模板全是注释，示例的质量仍取默认值 80。保留首行，只取消要改的字段的注释并填值：

```yaml
# yaml-language-server: $schema=./settings.schema.json
quality: 90
```

```sh
global-jr settings check image --project . --scope user
global-jr settings check image --project .
global-jr settings explain image --project .
```

`check` 带 `--scope` 只检查本层，省略时检查合并结果。例如，若插件要求最终有格式，单层只填质量可以通过，合并后仍缺格式则失败。

插件升级后以当前版本的声明为准。要刷新编辑器提示，另存并核对同层的 `schema` 输出，再替换本地 Schema。

## 修改与查询

```sh
global-jr settings set image quality 75 --project . --scope directory
global-jr settings get image --project .
global-jr settings explain image --project .
```

`get` 返回公开生效值，示例的 `quality` 为 75。`explain` 同时返回 `values` 和最终来源 `sources`，此时 `sources.quality` 为 `directory`。成功结果以 JSON 写到标准输出；失败时诊断写到标准错误，退出状态非零。

管理命令预检[设置请求](requests.md)，不执行动作。仍有待取请求时，`explain` 的 `requests` 列出候选，`values` 和 `sources` 是暂定结果；`check` 正常退出并返回 `ok: false` 和 `requests`；`get` 以非零状态退出，请改用受信调用方读取。

- `set` 修改一个顶层字段。字符串直接传，数字、布尔值、对象和数组按 JSON 传。值以 `-` 开头时，把选项移到前面，在值前加 `--`。
- `edit` 用进程的 `VISUAL` 或 `EDITOR` 打开副本。指定单个可执行文件，不带参数，等保存后再退出。取消时不保存。编辑器退出失败、本层校验失败或原文件已被他人改动时，不覆盖原文件。
- `global-jr settings unset image quality --project . --scope directory` 撤销目录覆盖，示例恢复到用户层的 90。字段不存在时返回 `changed: false`。允许的 `null` 是值，不是删除。自动修改不能保留其他内容时，用 `edit` 手动处理。

### 选择设置层和命名配置

`--project` 选择从哪个项目查找插件声明，`--scope` 选择要写入或检查的文件层。文件按稳定标识 `settings.id` 分开，改挂命令不换设置。每层默认读 `<根>/<id>/settings.yaml`，使用普通目录和 UTF-8 YAML 文件，路径不能经过符号链接。

| 文件层（从低到高） | 根目录 | 何时使用 |
| --- | --- | --- |
| `global` | `$JR_HOME/settings`，默认 `~/.jr/settings` | 给一个 JR 全局环境设基线 |
| `user` | `~/.config/jr/settings` | 同一系统用户跨项目、跨 JR 环境复用 |
| `directory` | 当前工作目录的 `.jr-settings` | 仅本目录，不向上查找，也不随 `--project` 改变 |

全局层或用户层只要允许存放禁用 `directory` 的字段（如解释器、凭据引用），读写该文件就需要绝对路径的设置根。请检查 `JR_HOME` 和用户主目录。共用文件与插件专属文件分别判断。

普通字段按声明允许的来源依次覆盖：**插件默认值 → 共用三层 → 插件专属三层 → 映射的环境变量 → 本次显式参数**。两组三层都按上表顺序。对象递归合并，数组和标量整体替换。设置正文中的 `$ref`、`$merge` 只作数据。

需要独立配置时，在目标层用 `init` 加 `--profile work`，后续读写也加同一选项。专属层改读 `<根>/<id>/profiles/work.yaml`，不继承 `settings.yaml`。也可单独提供 [`profiles/work.jr/` 请求](requests.md)。共用值仍参与合并，但不能代替命名配置。允许的各层都找不到该配置或选中文件无效时会报错。

## 声明插件设置

插件作者在提供方的 [`jr.yaml`](../../docs/projects/manifest.md#公开入口与依赖) 顶层声明一次 `settings`。管理命令读取公开声明，不调用业务模块。业务入口需要默认设置时[显式读取](#从-node-调用)，声明本身不向动作或命令注入参数。

试跑时使用独立的用户目录和 `JR_HOME`。在空目录 `image-demo/` 创建三个文件。先写 `jr.yaml`：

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

`image.mjs` 只需一个示例入口：

```js
export default function image() { return "ok"; }
```

在 `image-demo/` 运行 `global-jr settings list --project .`，应看到 `image`、`@demo/image`、`1.0.0`。在此目录[从模板开始](#从模板开始)。改挂整个命令时沿用提供方的声明；只把它嵌入另一个命令的子树时，根命令仍用自身项目的声明。

### 选择字段声明

- `id` 使用稳定包名或 `@作用域/包名`。清单省略时，从提供方项目的 `package.json` 取 `name`；直接调用 Node 时传入含 `id` 的声明。[打包](../../docs/distribution/package.md)时带上清单和引用文件，版本可写 `version: ./package.json#/version`。
- `fields` 和 `schema` 二选一。`fields` 中的字符串、数字、布尔值同时表示类型和默认值；数字按 `number` 处理。要限定整数或描述数组、对象，用字段 Schema。
- 字段默认自用。按上例在顶层字段标 `shared: true`，或在完整 `schema` 旁声明 `"shared": ["python"]`。各插件保留自己的默认值。共用与环境变量映射彼此独立，均受 `sources` 限制。凭据字段只能自用。
- 完整的 `schema` 可内联或引用项目内的 JSON/YAML。根对象用 `properties` 明列字段，禁止额外字段。字段可用 `$ref` 引用本地 `#/$defs/…` 或 `#/definitions/…` 的非递归定义。只取顶层字段的 `default`。可合并对象的必填项和跨字段条件留到合并后检查，数组元素须一次填全。
- 在 `settings` 下用 `sources` 按顶层字段限制来源，如 `{"quality":["user","directory","explicit"]}`。可选三种文件层、`env` 和 `explicit`。用 `env` 映射允许环境来源的普通字段，如 `{"format":"DEMO_FORMAT"}`。不要映射凭据变量。硬限制和授权仍由业务方检查。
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

挂载名换成了 `picture`，标识和版本不变。若前面在用户层设了 90，这里仍是 90、来源 `user`，即使原目录保留着 75。

## 从 Node 调用

沿用上面的 `options.json`。用 `global-jr check` 返回的 `readme` 找到完整发行版根目录。在 `image-demo/` 按用途选择一种方式接入 `@just-run/settings`：

- **按锁恢复或交付应用**：在具名项目的 `package.json` 中将 `dependencies` 下的 `@just-run/settings` 设为随版 `packages/settings/package.json` 的精确版本。首次安装运行 `global-jr install --project .`，保留[锁和随版包来源](../../docs/installation/dependencies.md#pnpm-与工作区)。已有锁时按锁恢复。
- **仅在本机试用**：把路径换成完整发行版中的实际目录，运行 `pnpm add file:/path/to/jr/packages/settings`，让 pnpm 同时安装运行依赖。这个来源依赖本机 JR 目录，不能用于离线应用打包。

将以下代码存为 `read.mjs`。运行只需要 Node 和项目依赖，无需 CLI。

```js
import { createSettings } from "@just-run/settings";
import options from "./options.json" with { type: "json" };

const settings = createSettings(options.settings);
const { values, sources } = await settings.resolve();
console.log(values.quality, sources.quality);
```

在 `image-demo/` 运行 `node read.mjs`，用同目录的 `global-jr settings explain @demo/image --project .` 对照值和来源。嵌套对象的子字段来源用 JSON Pointer 表示，如 `sources["/output/width"]`。

分发插件也用精确版本，通过完整 JR [接入本地插件包](../../docs/installation/dependencies.md#直接使用源码和包)时由安装命令准备来源。只想复制单文件时，取 JR 目录中的 `plugins/settings/index.mjs`，将导入名换成 `"./index.mjs"`。

`createSettings` 接收声明对象，外置 Schema 须先读成对象。第二个参数可指定 `cwd`、`home`、`jrHome`、`env` 和 `profile`；静态文件只涉及允许目录层的字段时，相对 `JR_HOME` 按 `cwd` 解析。

`resolve()` 读取全部字段，`resolve("quality")` 或 `resolve(["quality", "format"])` 只返回所选字段的值和来源。显式参数只覆盖本次调用，如 `resolve({ quality: 95 })` 或 `resolve("quality", { quality: 95 })`。需要[运行 JR 计算默认值](requests.md)时用异步入口；`resolveSync` 在遇到待取请求时会报错。要让设置选择稍后调用的动作，见[绑定回调](providers.md#绑定稍后调用的动作)。

业务插件只需传自己的声明。编写共用设置管理工具时，同一模块的 `createSharedSettings([options.settings], context)` 接收声明数组，返回相同的管理接口，如 `await shared.unset("user", "python")`。这里的 `context` 不含 `profile`。
