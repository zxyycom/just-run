# 从启动 JR 到接入和组合工具

先核对 JR 入口，再决定哪个项目使用工具。只给当前项目用，按[本地接入](#接入工具)操作；多个目录共用命令，先查[全局工具](#调用全局工具)。要在请求里给另一个项目接入工具，见[组合管理动作](#在请求中组合管理动作)。

## 运行 JR

准备 Node.js 24.18+。按手里的文件选择入口，不必先改 PATH：

- **完整安装**：按 [README 首装步骤](../../README.md#第一次运行)核验、安装并试跑。已有安装目录要升级时，先看[目录安装与升级](../../plugins/delivery/docs/directory.md)。
- **普通 Node 包**：由 pnpm 安装和锁定 `just-run`，用[项目内的两个命令](#使用项目安装的-jr)。
- **多个项目共用入口**：用[受管部署](../../plugins/launcher/docs/managed.md)在受信的本机安装中选宿主。项目子目录里用 `jr --jr-explain` 查选择依据，`global-jr` 跳过项目选版。
- **只有 `just-run.min.mjs`**：用受信来源的同版 `SHA256SUMS.txt` 核对 SHA-256。把文件放在项目外的新目录。
- **源码仓库**：先[准备源码环境](../development/setup.md#从本仓运行)，用 `plugins/launcher/main.ts` 作入口。
- **已有命令**：用 `global-jr check` 核对入口。只有 `jr` 时，在项目外用 `jr check`。

用单文件或源码时，在入口目录按[启动器说明](../../plugins/launcher/README.md#临时使用两个命令)补齐本次会话的 `jr` 和 `global-jr`。确认 `global-jr check` 返回 `ok: true` 且 `entry` 指向预期文件。

要在新终端使用受管入口，先用部署下的 `bin/jr` 和 `bin/global-jr` 绝对路径核对。若直接使用某个发行版，另按[全局启用 JR](../../plugins/install/docs/commands.md#全局启用-jr)准备发行源并创建链接。全局写入和修改 PATH 分别授权。

### 使用项目安装的 JR

在含 `package.json` 的消费项目根目录安装受信的 `just-run` 包。pnpm 会安装运行依赖，先确认包源和写入范围。
例如运行 `pnpm add ../just-run.tgz`，按实际文件名替换路径。保留压缩包和 `pnpm-lock.yaml` 供恢复。

在同一目录试用。若已有自定义全局命令，可在临时会话中将 `JR_HOME` 指向独立的空目录，以使用默认自检。Windows 用同目录的 `.cmd` 文件。

```sh
./node_modules/.bin/global-jr check
./node_modules/.bin/global-jr inspect --in node_modules/just-run
./node_modules/.bin/jr --help
```

第一条应返回 `ok: true`，`entry` 指向本次安装的 `just-run` 包内，`jr` 与第二条宿主清单的 `version` 相同。第三条按[最近项目](../../plugins/launcher/README.md#确认用的是哪一份-jr)选命令。

使用普通包时，下文的 `jr` 和 `global-jr` 均指这对本地入口。切换工作目录后，用这两个文件的绝对路径。这样会一直使用该安装；换目录时也要换宿主，改用[受管选版](../../plugins/launcher/docs/managed.md#从项目子目录核对选版)。

### 绑定普通 Node 包中的工具动作

[项目安装的 JR](#使用项目安装的-jr) 与完整安装共用说明页布局，但动作清单沿用源码路径。把所需的别名加到消费项目根目录 `jr.yaml` 的 `plugins` 下：

```yaml
plugins:
  builder: ./node_modules/just-run/plugins/distribution/jr.yaml
  manage: ./node_modules/just-run/plugins/manager/jr.yaml
  query: ./node_modules/just-run/plugins/declarations/jr.yaml
```

绑定 `builder` 后，在消费项目根目录核对动作来源：

```sh
./node_modules/.bin/global-jr show build --from builder --kind action --in .
```

应看到 `provider: jr-builder`。若只找到 `jr-build`，请核对路径：`plugins/build/jr.yaml` 仅在完整安装中指向 `jr-builder`。

## 查阅本机文档

从 `global-jr check` 返回的 `readme` 打开本版 [README](../../README.md)，离线查[清单字段](manifest.md)、[请求语法](../../plugins/dsl/docs/requests.md)和[笔记示例](../../examples/command-tree/README.md)。标有“联网”的链接指向源码仓库。

只有单文件时，先用下面的 Skill。要取得[全部随版示例](../../examples/README.md)，使用[完整安装](../../README.md#第一次运行)。查已接入工具的说明，在使用方根目录用 `global-jr deps <别名> --in .` 找[阅读入口](../../plugins/manager/docs/query.md#读取查询结果)。

### 获取随版 Skill

运行 `global-jr skill`，从标准输出取得本版 [Just Run Skill](../../skills/just-run/SKILL.md) 的完整 Markdown。单文件也可离线读取。

可直接把输出交给助手。要让客户端持续发现它，按客户端约定将原文（含开头的元数据）保存为技能目录下的 `just-run/SKILL.md`。升级 JR 后重新取出并核对差异，客户端副本不会自动更新。

## 核对 JR 随版动作

**完整安装**：从[随版工具动作](../../plugins/README.md#组合随版工具动作)找到清单路径。在安装根目录先看列表，再查动作的契约和[示例](manifest.md#示例的展示顺序)：

```sh
global-jr show --in plugins/time --kind action
global-jr show after --in plugins/time --kind action
```

两次都应看到 `after` 的说明：`at` 加上毫秒间隔 `delay` 得到 `nextAt`，`delay` 为 `null` 时停检。详情还给出 `{at: 1000, delay: 5000}`，可[在请求中试算](../../plugins/time/README.md#在请求中试算)。

随版动作可能共用模块。请直接绑定安装目录中的清单，保留相对布局。提供方声明了设置时，在使用方目录用 [`global-jr settings get <依赖别名> --in .`](../../plugins/settings/README.md#修改与查询) 核对生效值。

## 选择操作范围

用 `jr --help` 和 `global-jr --help` 对照[项目命令和全局命令](../../plugins/launcher/README.md#确认用的是哪一份-jr)。**操作对象由具体命令决定**。在笔记项目里，`global-jr run count.yaml` 用笔记动作，`global-jr install` 管理全局依赖。

下表使用默认的 `global-jr`。`--in .` 指定当前目录，不向上找，也不切换工作目录。在子目录中操作时，将 `.` 换成使用方根目录。

| 任务 | 指定当前项目 | 省略 `--in .` 时 |
| --- | --- | --- |
| [查依赖和入口](../../plugins/manager/docs/query.md) | `global-jr deps --in .`、`global-jr show --in .` | 查全局环境 |
| [按需求找入口](../../plugins/manager/docs/search.md) | `global-jr search 字符数 --in .` | 查全局环境和它的直接依赖 |
| [运行依赖命令](../../plugins/manager/docs/query.md#调用直接依赖的命令) | `global-jr exec --in . --from notebook -- notes count Hello` | 在全局依赖中找 `notebook` |
| [恢复依赖](../../plugins/install/docs/dependencies.md#恢复已有依赖) | `global-jr install --in .` | 管理全局环境；`add`、`use`、`update`、`remove` 同理 |
| [看展开的清单](../../plugins/manager/docs/query.md#读取展开后的清单) | `global-jr inspect --in .` | 未指定文件时找最近的 `jr.yaml` |
| [预览或执行请求](invocation.md#从目录找到入口) | `global-jr preview --in . count.yaml`，执行换成 `run` | 用最近清单的动作 |
| [查设置](../../plugins/settings/README.md#找到插件和可填字段) | `global-jr settings list --in .` | 查全局设置声明；写入层另由 `--scope` 指定 |

**写入依赖时**，`--in` 不能指向 `JR_HOME` 或它的目录别名。获准改动全局依赖后，用 `global-jr` 并省略 `--in`。从请求或 Node 写入时，按[各入口的约定](../../plugins/install/README.md#获得写入授权后选入口)选择全局。

## 接入工具

在使用方根目录用 `global-jr deps --in .` 查直接依赖。已接入的工具可[按别名调用](../../plugins/manager/docs/query.md#调用直接依赖的命令)。要改动依赖，先[核对来源、联网和写入权限](../../plugins/install/README.md#获得写入授权后选入口)。

- **已声明但缺件**：用 [`global-jr install --in .` 恢复](../../plugins/install/docs/dependencies.md#恢复已有依赖)。**不要写成 `global-jr install .`**，位置参数 `.` 会触发[作者目录构建和本机发布](../../plugins/install/docs/releases.md#从作者目录安装)。
- **新接入**：源码或包用 [`add`](../../plugins/install/docs/dependencies.md#直接使用源码和包)，JR 发行版用 [`use`](../../plugins/install/docs/releases.md)。[预取发行版](../../plugins/install/docs/releases.md#预取发行版)只备好文件，不启用工具。
- **换版**：JR 发行依赖可先[临时试用](../../plugins/install/docs/releases.md#临时试用)，再[按别名更新](../../plugins/install/docs/releases.md#持久切换)。`update` 省略别名会更新全部依赖，含 pnpm 包。

### 在项目中组合笔记动作

按[源码接入示例](../../plugins/install/docs/dependencies.md#直接使用源码和包)在空工作目录并排准备完整的 `command-tree/` 副本和 `app/`。在 `app/jr.yaml` 写 `plugins: {}`，进入 `app/` 执行：

```sh
global-jr add ../command-tree --in .
global-jr deps notebook --in .
```

先从 `add` 的 `tools[0].alias` 核对别名 `notebook`，再从 `deps` 核对 `directory` 指向受信副本、`defaultAction` 是 `count`。

在 `app/` 新建 `count.yaml`，用别名调用默认动作：

```yaml
run: {$notebook: {text: "  Notes  "}}
```

预览也可能加载模块。执行 `global-jr preview count.yaml`，确认动作是 `notebook`；再执行 `global-jr run count.yaml`，首项的 `result` 应为 `5`。

`global-jr show --in .` 仍返回 `[]`。要组合多个动作，见[给回调加别名](exports.md#从另一份清单调用动作)；要给下游提供命令，见[挂载命令树](commands.md#组合已有命令)。沿用本例时，把那两处的 `book` 换成 `notebook`。

## 调用全局工具

先用 `global-jr deps` 确认全局环境中的别名和来源。下例假定使用默认全局环境，笔记工具的别名为 `notebook`。

若还没有接入，先确认获准修改全局环境且无同名冲突，再到受信副本 `command-tree/` 的上一级执行 `global-jr add ./command-tree`。保留该源码目录。

用 `global-jr deps notebook` 确认目录和命令名 `notes`，再运行 `global-jr notes count "Quick start"`，应输出 `11`。要直接输入 `notes`，另行[创建命令链接](../../plugins/install/docs/commands.md#管理独立命令)。

**默认全局环境优先匹配 JR 的子命令**。即使工具也提供 `remove`，直接用 `global-jr remove` 指定依赖仍是移除操作。

重名时先查提供方的原命令名，再用 [`exec` 点名调用](../../plugins/manager/docs/query.md#调用直接依赖的命令)。以 `notebook` 为例，最后一条也应输出 `11`：

```sh
global-jr show --from notebook --kind cli
global-jr exec --from notebook -- notes count "Quick start"
```

## 在请求中组合管理动作

要把一次接入得到的别名传给下一步查询，用管理插件的 `add` 和 `deps` 动作。另开空工作目录，并排准备：

- `command-tree/`：复制完整的受信[笔记项目](../../examples/command-tree/jr.yaml)。
- `app/`：要写入的使用方，新建 `app/jr.yaml`，填入 `plugins: {}`。
- `tools/`：运行请求的项目。在 `tools/jr.yaml` 中将[完整安装](../../plugins/README.md#组合随版工具动作)或 [`tools/` 内安装的普通 Node 包](#绑定普通-node-包中的工具动作)的管理动作绑定为 `manage`。

在 `tools/` 运行 `global-jr deps manage --in .`，确认 `directory` 指向本版管理动作目录，`entries` 包含 `add` 和 `deps`。

### 接入后按别名查询

让 `add` [写入指定使用方](../../plugins/manager/README.md#指定写入目标)，把[安装结果](../../plugins/install/docs/dependencies.md#核对安装结果)中的别名交给 [`deps`](../../plugins/manager/README.md#在请求中查询依赖)。两步传同一个 `in`，否则可能查到另一项目。

将以下绑定加到 `tools/jr.yaml` 的 `plugins` 下，与 `manage` 同级：

```yaml
connect:
  module: ./connect.mjs
  callbacks: {/add: {}, /lookup: {}}
```

将函数保存为 `tools/connect.mjs`。它只在接入成功并取得工具后查询：

```js
export default async function connect({ in: directory, target, add, lookup }, ctx) {
  const added = await ctx.call(add, { in: directory, target });
  const tool = added.tools?.[0];
  if (!tool) throw new Error("没有接入 JR 工具");
  return ctx.call(lookup, { in: directory, alias: tool.alias });
}
```

将请求保存为 `tools/connect.yaml`。两条相对路径都从运行请求的工作目录算起：

```yaml
run:
  $connect:
    in: ../app
    target: ../command-tree
    add: {$manage.add: {}}
    lookup: {$manage.deps: {}}
```

获准写入 `app/` 后，在 `tools/` 运行 `global-jr run connect.yaml`。首项的 `result.alias` 应为 `notebook`，`result.entries` 应含 `count` 动作。

查询失败不会撤销已经成功的接入，重试前先查 `global-jr deps --in ../app`。

## 托管动作换版

本机[试用或切换版本](../../plugins/install/docs/releases.md#安装与选版)不会切换已部署的绑定。[移除依赖](../../plugins/install/docs/dependencies.md#移除依赖与处理失败)前先核对服务是否仍需原件。

管理员先[核对授权和目标实例](../../plugins/service/docs/operations/management.md#检查目标服务)，用 `--connect-only` 只查已运行的实例。按原接入方式选择：

- **动态接入**：在 `attachments` 中找到接入名，沿用原清单和别名，[重新预览并核准修订](../../plugins/service/docs/operations/attachments.md#选择实现与换版)。已授权 `dev: true` 的源码重载另看[生效范围](../../plugins/service/docs/operations/attachments.md#预览并启用)。
- **配置开放**：从服务的 `catalog` 选候选，用 [`register` 切换新提交的绑定](../../plugins/service/docs/operations/management.md#切换新提交的绑定)。

切换后再查绑定和修订。在途任务和已登记待办沿用原绑定，保留[恢复所需的旧版文件](../../plugins/service/docs/operations/recovery.md#保存和恢复)。
