# JR Settings：管理插件设置

**使用已有插件**：先[找到可填字段](#找到插件和可填字段)，再[生成配置模板](#从模板开始)或[查实际值和来源](#修改与查询)。需要多个插件共用同一设置时，见[共用一个值](#共用一个值)。

**第一次试用**：没有插件时，先[创建本地示例](docs/development.md#声明插件设置)，看到 `list` 结果后回到本页。

**开发插件**：固定值和批次文件里的值可直接传给处理函数，[无需 Settings](docs/development.md#什么时候需要-settings)。要沿用用户偏好，入口须按声明[读取设置](docs/development.md#从-node-调用)再传值。

**独立 Node 应用**：从 JR 发行附件[取得并锁定 `@just-run/settings`](../../docs/composition/node-modules.md)，再按需[选择导入入口](docs/development.md#从-node-调用)。不必安装管理命令。

## 找到插件和可填字段

先[准备全局命令](../../docs/composition/tools.md#运行-jr)。在含 `jr.yaml` 的项目根目录运行第一条，把后两条中的 `image` 换成查到的标识或别名：

```sh
global-jr settings list --in .
global-jr settings schema image --in . --scope user
global-jr settings explain image --in .
```

`list` 返回 JSON 数组，每个提供方列一次。按 `id` 或 `names` 中的依赖别名、命令挂载名选插件，核对 `version` 和 `source`。同一标识有多个来源时，先消除冲突。

本项目和直接依赖都能声明设置，即使没有公开命令。设置查询不会沿别名遍历间接依赖的私有绑定；跨层提供设置时，注意[挂载为根命令还是子命令](docs/development.md#在另一个项目改挂命令)。返回 `[]` 表示当前范围没找到声明。

`schema` 列出指定层允许填写的字段和范围，`explain` 给出合并后的值和来源。**`--in` 选插件声明，`--scope` 选配置文件层**。

查全局环境时省略 `--in .`，查当前目录能填哪些字段时用 `--scope directory`。见[设置层和覆盖顺序](#选择设置层和命名配置)。

只使用受信声明。**普通值会公开显示，不要填写密钥。**

凭据字段只接受全局或用户层的具名引用，如 `credentials: {from: work-r2}`。管理命令只检查和返回引用；需要实际值时，由执行端调用[受信设置提供方](docs/providers.md)并核对授权。

## 先试一次目录覆盖

以下步骤使用[示例项目](docs/development.md#声明插件设置)的隔离环境，在 `image-demo/` 中运行。已有目录设置时先备份该层文件；`unset` 删除该层的字段，**不能找回被 `set` 覆盖的旧值**。

```sh
global-jr settings schema image --in . --scope directory
```

在 `properties.quality` 确认类型为 `integer`、范围是 1–100，再运行：

```sh
global-jr settings explain image --in .
global-jr settings set image quality 75 --in . --scope directory
global-jr settings explain image --in .
global-jr settings unset image quality --in . --scope directory
global-jr settings explain image --in .
```

在全新的示例环境中，三次 `explain` 的 `values.quality` 和 `sources.quality` 应依次是 `80 / default`、`75 / directory`、`80 / default`。

临时把 `75` 改成 `101` 会因超出上限而失败，原值不变。

只改一个字段可直接用 `set`。想在编辑器中填写多个字段，见[从模板开始](#从模板开始)；要排查“写入成功但没生效”，先[核对设置层](#选择设置层和命名配置)。

## 从模板开始

要跨项目使用同一个值，先看用户层能填什么，再创建文件。请先撤销试跑时的目录覆盖，以便直接看到用户层的效果：

```sh
global-jr settings schema image --in . --scope user
global-jr settings init image --in . --scope user
```

`schema` 只输出单层 JSON Schema，默认选 `user`。`init` 返回 YAML 路径 `file` 和同目录的 `schemaFile`，任一已存在就拒绝覆盖。已有设置可直接[修改与查询](#修改与查询)。

用支持 YAML Schema 的编辑器打开 `file`。首行关联本地 Schema，离线也能提示字段和范围。模板全是注释，示例的质量仍取默认值 80。保留首行，只取消要改的字段的注释并填值：

```yaml
# yaml-language-server: $schema=./settings.schema.json
quality: 90
```

保存后运行：

```sh
global-jr settings check image --in . --scope user
global-jr settings check image --in .
global-jr settings explain image --in .
```

示例两次检查都应返回 `ok: true`，最终 `values.quality` 为 `90`，`sources.quality` 为 `user`。

`check` 带 `--scope` 只检查本层，省略时检查合并结果。例如，若插件要求最终有格式，单层只填质量可以通过，合并后仍缺格式则失败。

插件升级后以当前版本的声明为准。要刷新编辑器提示，另存并核对同层的 `schema` 输出，再替换本地 Schema。

## 修改与查询

想核对正在使用的配置，在项目根目录运行：

```sh
global-jr settings get image --in .
global-jr settings explain image --in .
```

`get` 只返回公开的生效值，`explain` 还会显示来源。若按模板设置了 90，却仍看到 `75 / directory`，说明目录覆盖还在，按下文撤销。

成功结果以 JSON 写到标准输出；失败时诊断写到标准错误，退出状态非零。

### 结果不完整时

管理命令只预检[内联动作和文件请求](docs/requests.md)，不执行取值动作。若 `explain` 列出 `requests`，`values` 和 `sources` 只是暂定结果：

- 不带 `--scope` 的 `check` 正常退出，但返回 `ok: false` 和 `requests`。指定层时只报告本层待取请求。脚本须检查 `ok`，不能只看退出码。
- `get` 以非零状态退出。核对请求来源后，使用[已接入全局动作的入口](docs/requests.md#核对显式参数和按需执行)调用 `resolve()` 取值。

### 写入和撤销

- `set` 修改一个顶层字段。字符串字段直接传文本，可空字符串还可传 `null` 表示空值。其他字段优先按 JSON 解析。例如同时允许字符串和整数时，`42` 是整数，`'"42"'` 是字符串。
  值以 `-` 开头时，把选项移到前面，在值前加 `--`。
- 在允许[内联动作](docs/requests.md#为单个字段填写动作)的字段上，`set` 也接收单动作 JSON 对象，如 `'{"$findPython":{}}'`。要保存外观相同的字符串，用 `edit` 写带引号的 YAML 字符串。
- `edit` 用进程的 `VISUAL` 或 `EDITOR` 打开副本。指定单个可执行文件，不带参数，等保存后再退出。取消时不保存。编辑器退出失败、本层校验失败或原文件已被他人改动时，不覆盖原文件。
- `unset` 撤销字段，字段不存在时返回 `changed: false`。允许的 `null` 是值，不是删除。自动修改不能保留其他内容时，用 `edit` 手动处理。

例如，执行 `global-jr settings unset image quality --in . --scope directory` 后用 `explain` 核对。若按模板设置过 90，应恢复为 `90 / user`。

### 选择设置层和命名配置

例如，在 `app/` 中给 `set` 指定 `--in ../image-demo --scope directory`，JR 读取 `image-demo` 的声明，把值写进 `app/.jr-settings/`。

文件按稳定标识 `settings.id` 分开，改挂命令不换设置。每层默认读 `<根>/<id>/settings.yaml`，使用普通目录和 UTF-8 YAML 文件，路径不能经过符号链接。

| 文件层（从低到高） | 根目录 | 何时使用 |
| --- | --- | --- |
| `global` | `$JR_HOME/settings`，默认 `~/.jr/settings` | 给一个 JR 全局环境设基线 |
| `user` | `~/.config/jr/settings` | 同一系统用户跨项目、跨 JR 环境复用 |
| `directory` | 当前工作目录的 `.jr-settings` | 仅本目录，不向上查找，也不随 `--in` 改变 |

全局层或用户层只要允许存放禁用 `directory` 的字段（如解释器、凭据引用），读写该文件就需要绝对路径的设置根。请检查 `JR_HOME` 和用户主目录。共用文件与插件专属文件分别判断。

普通字段按声明允许的来源依次覆盖：**插件默认值 → 共用三层 → 插件专属三层 → 映射的环境变量 → 本次显式参数**。两组三层都按上表顺序。对象递归合并，数组和标量整体替换。

受信全局层和用户层可用[动作计算默认值](docs/requests.md)。目录层、普通对象和嵌套数据不解释为动作；普通设置中的 `$ref`、`$merge` 不会展开。

需要独立配置时，在目标层用 `init` 加 `--profile work`，后续读写也加同一选项。
专属层改读 `<根>/<id>/profiles/work.yaml`，不继承 `settings.yaml`。也可单独提供 [`profiles/work.jr/` 请求](docs/requests.md)。

共用值仍参与合并，但不能代替命名配置。允许的各层都找不到该配置或选中文件无效时会报错。

## 共用一个值

例如，项目里有 Image Kit 和 Video Kit，分别挂为 `image` 和 `video`。先查看允许共用的字段，再设置两者共用的 Python。

**本例从隔离的空设置开始**：按[示例项目](docs/development.md#声明插件设置)隔离用户主目录和 `JR_HOME`，确保全局、用户和当前目录三层设置均为空，且未设置 `IMAGE_KIT_PYTHON` 和 `VIDEO_KIT_PYTHON`。

共用值会影响读取同一文件的其他插件。请把示例路径换成实际解释器路径：

```sh
global-jr settings schema --shared --in .
global-jr settings set --shared python /opt/media/bin/python --scope user --in .
global-jr settings set image python /opt/image/bin/python --scope user --in .
global-jr settings explain image --in .
global-jr settings explain video --in .
global-jr settings unset image python --scope user --in .
global-jr settings explain image --in .
```

对照 `values.python` 和 `sources.python`：撤销前，`image` 用专属路径（`user`），`video` 用共用路径（`shared:user`）。撤销后，`image` 也回到共用路径（`shared:user`）。

试完可用 `global-jr settings unset --shared python --scope user --in .` 清除本例新增的共用值。
本例从空设置开始，此时 `explain` 不再列出 `python`，两个媒体插件各自选择平台默认解释器。

`unset` 只撤销指定层的字段。若撤销后还剩全局共用值且没有其他覆盖，`explain` 会列出该值，来源为 `shared:global`。

只有显式声明共用的字段才参与，图片质量仍归图片插件。

用 `--shared` 代替插件名管理各层根目录下的 `.shared.yaml`，不带 `--profile`。`init` 同时生成 `.shared.schema.json`。

管理范围取自所选项目或全局环境中的插件声明；同名共用字段的约束或允许来源不兼容时，先核对各方声明。请保留其他环境的字段，用对应环境管理它们。

`get --shared` 只看共用文件；核对某个插件最终用什么，请对其标识或别名运行 `explain`。
