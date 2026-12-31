# 使用 JR 发行版

先选[使用方](dependencies.md#选择使用方)。`global-jr` 的 `install`、`use` 和 `update` 默认管理全局环境，加 `--in .` 管理当前项目。每个使用方单独锁定依赖。Node 包由 [`add` 和 pnpm](dependencies.md#直接使用源码和包) 接入。

要换的是**运行命令的 JR 宿主**时，先区分[按次指定版本](../../launcher/docs/managed.md#按次指定版本和环境)和[切换或回退受管默认版](../../launcher/docs/managed.md#切换与回退默认版)。下面的 `--version`、`use` 和 `update` 用于发行依赖。

- 已在 `jr.yaml` 声明：用 [`global-jr install --in .` 恢复](dependencies.md#恢复已有依赖)。要复现锁定版本，见[按锁恢复](#按锁恢复)。
- 首次启用：用 `use` [按名称选源](#按名称安装)或[指定发行清单](#指定发行清单)，不必先预取。要让 `jr` 在新终端可用，见[全局启用 JR](commands.md#全局启用-jr)。
- 要换版：先[预取](#预取发行版)候选，在原项目[临时试用](#临时试用)，核对结果后再[持久切换](#持久切换)。
- 已指定来源的全局别名要换源：用 [`switch-source`](#更换发行源) 准备、预览，再决定是否切换。
- 还没有发行清单，只有受信源码目录：可[构建并在本机发布](#从作者目录安装)。

## 预取发行版

**先看目标是什么**。下表只适用于 JR 发行版。`install` 指定[包别名](dependencies.md#恢复已有依赖)可能切换实际版本，指定[作者目录](#从作者目录安装)会执行构建和发布。`install --in .` 则是恢复使用方依赖。

| 已知信息 | 命令 |
| --- | --- |
| 源名和发行名 | `global-jr install stamp --source local` |
| 已声明的发行依赖别名和候选版本 | `global-jr install marker@2.0.0 --in .` |
| 发行清单文件 | `global-jr install ./feed/jr.yaml --in .` |

预取会准备指定的 JR 发行版和运行依赖，保留使用方声明、锁和命令链接。用返回的 `name`、`version` 核对版本，从 `manifests` 数组取本机清单路径。安装发行清单不执行目标项目的安装脚本。

要临时试用另一版，使用方必须已有该发行依赖的匹配锁，候选也必须来自同一来源。

## 按名称安装

先[查询发行源](../../manager/docs/query.md#查询发行源)，核对名称、来源和查询返回的版本。例如 `global-jr deps stamp --source local` 查 `local` 源中的 `stamp`。以下命令**选一条**启用到全局环境：

- `global-jr use stamp`：首次按[源顺序](#默认目录与自定义源)查找，优先复用该源已下载的匹配版本。若选中 `1.2.0`，默认写入 `^1.2.0`。
- `global-jr use stamp@1.2.0 --source local`：指定来源并固定精确版本。

缺件时 `use` 会下载。用 `global-jr deps stamp` 核对版本和来源。若要给当前项目指定不同别名，先[在清单中声明](#在本地项目中按名称声明依赖)。

## 指定发行清单

假设工作目录下有 `feed/` 和 `app/`，前者是[发布得到的完整发行源](../../build/docs/artifacts.md#构建与发布)，后者的 `jr.yaml` 只写 `plugins: {}`。选一种方式启用：

- **用命令**：在工作目录执行 `global-jr use ./feed/jr.yaml --in ./app`。清单参数相对工作目录，首次按发行项目名建立绑定。省略 `--in ./app` 会启用到全局环境。
- **自己指定别名**：将 `app/jr.yaml` 改成 `plugins: {marker: ../feed/jr.yaml}`。这里的路径相对使用方清单。在 `app/` 运行 `global-jr install --in .`。

在 `app/` 运行 `global-jr deps --in .` 核对别名和版本。保留原发行源供恢复和更新。发行清单地址不能与 `--source` 并用。已有匹配锁时，再次 `use` 同一清单会沿用原锁；要重读清单，用 [`update`](#持久切换)。

给 `use` 传清单文件时，文件须描述发行制品或索引。若 `jr.yaml` 是本地源码清单，改用 [`add` 接入所在目录](dependencies.md#直接使用源码和包)，或直接在 `plugins` 中引用清单。

## 在本地项目中按名称声明依赖

在使用方的 `jr.yaml` 中，用 `release` 指定发行名，用 `plugins` 下的键给它取本地别名：

```yaml
plugins:
  marker: {release: stamp, version: ^1.2.0, source: local}
```

在使用方目录运行 `global-jr install --in .`，再用 `global-jr deps marker --in .` 核对 `alias: marker`、`name: stamp` 和实际版本。

若 `stamp` 公开了 `mark` 动作，使用方就能写 `run: {$marker.mark: hello}`。其他写法：

- 别名与发行名相同、按默认源顺序查找时，可简写为 `stamp: ^1.2.0`。
- 只在开发时使用，可在 `release` 同级加 [`dev: true`](../../../docs/composition/manifest.md#运行依赖与作者命令)，默认交付时排除该绑定。
- 旧声明的 `project` 仍可读。安装不会为改名而重写清单；只把键名换成 `release` 时可沿用原锁，两个键不能并写。

`release` 用于本地使用方。[发布 JR 发行版](../../build/docs/artifacts.md#构建与发布)时，交付给下游的发行依赖须用清单地址。完整示例见[发布两个版本](../../../examples/project-versions.md)。

## 安装与选版

同一发行版的命令和动作共用版本。当前项目和全局环境可以同时使用不同版本，更新一方不会改写另一方的锁。

| 范围 | 锁文件 | 更新一个项目 |
| --- | --- | --- |
| 当前项目 | 使用方 `jr.yaml` 同级的 `jr.lock` | `global-jr update marker --in .` |
| 全局环境 | `JR_HOME/jr.lock` | `global-jr update stamp` |

`jr.yaml` 声明允许的版本范围，`jr.lock` 固定实际版本。按名称声明时，`^1.2.0` 允许同一主版本内从 `1.2.0` 起的更新，`~1.2.0` 限定在 `1.2.x`，`1.2.0` 只接受该版。省略范围时可跨主版本。

### 临时试用

对已锁定的 JR 发行依赖，`--version` 可从同一来源选取已下载的精确版本。它只影响本次查询或调用，不改声明和锁，也不传给子项目。不能用它替 pnpm 包选版。

- **已点名直接依赖**：[`search --from`](../../manager/docs/search.md#限定范围)、[`show --from`](../../manager/docs/query.md#选择查询范围) 和 [`exec`](../../manager/docs/query.md#调用直接依赖的命令) 必须显式指定 `--in`，版本只写 `--version 2.0.0`，放在 `exec` 的分隔符 `--` 前。
- **从本项目选入口或运行请求**：不带 `--from` 的 `show`、`preview` 和 `run` 用 `--version marker@2.0.0`。只有一个项目依赖时可省略别名和 `@`。选版不会把依赖加入本项目的公开列表。

以[两个版本示例](../../../examples/project-versions.md#试用并切换项目版本)的 `app/` 为例。确认 `global-jr deps marker --in .` 仍显示第一版，原源已有第二版。用 PowerShell 会话函数时，把分隔符 `--` 写成 `'--'`。

```sh
global-jr install marker@2.0.0 --in .
global-jr show mark --from marker --kind action --in . --version 2.0.0
global-jr exec --in . --version 2.0.0 --from marker -- stamp hello
global-jr run --version marker@2.0.0 request.yaml
global-jr exec --in . --from marker -- stamp hello
global-jr run request.yaml
```

查询显示 `2.0.0`，带 `--version` 的脚本输出和动作回执的 `result` 中 `v` 都是 `2`。最后两条仍按原锁执行，`v` 应为 `1`。

若使用方自己在 `exports.cli` 声明了调用 `$marker.mark` 的命令，也可用 `jr --version marker@2.0.0 <本项目命令> [参数...]`。
上例的 `app` 没有公开命令，直接用 `exec` 调提供方的脚本。

### 持久切换

先用 `global-jr deps marker --in .` 核对实际别名、来源和版本，检查 `jr.yaml` 的约束，保留原声明、锁和恢复所需的制品。全局操作去掉 `--in .` 并改用全局别名。

全局换版期间，[发行直链可能短暂缺失](commands.md#换版时找不到命令)。避开需要连续使用命令的时段，遇到[写入冲突](dependencies.md#同一全局环境的写入冲突)先等另一项操作结束。

| 目标 | 操作 |
| --- | --- |
| 按名称声明，固定到指定版 | `global-jr use marker@2.0.0 --in .`。不写 `@版本` 则优先保留匹配锁，不能用来追新版 |
| 按现有约束更新 | `global-jr update marker --in .`。具名依赖从锁定源选取约束内的最高版本；路径依赖重读原清单 |
| 允许具名依赖越过声明约束 | `global-jr update marker --in . --latest`。越界时精确版本改为所选版，范围改为以所选版起算的 `^` 范围 |

**省略 `update` 的别名会更新全部依赖，含 pnpm 包**。路径依赖不能用 `use 别名@版本` 固定；要改绑另一版清单，按下节核对来源。

切换后检查[安装结果](dependencies.md#核对安装结果)的 `previousVersion` 和 `version`，重查 `deps`，去掉 `--version` 复跑命令和请求。更新失败时按[失败处理](dependencies.md#移除依赖与处理失败)复核原锁和实际版本。托管服务须[另行切换绑定](../../../docs/composition/tools.md#托管动作换版)。

### 更换发行源

`switch-source` 只更换当前 `JR_HOME` 的全局绑定。要改本地项目，核对并编辑项目声明，再[更新该别名](#持久切换)。

**JR 自身换源**：用独立于旧链接的受信入口[准备会话函数](../../launcher/README.md#临时使用两个命令)。
[具名实例下次启动](../../service/docs/operations/instances.md#第一次启动)按该 Home 的全局发行绑定选版，先[核对兼容性和备份](../../service/docs/operations/recovery.md#升级和回退)。
换源不改受管默认版，不重启服务，切回也不恢复业务数据。

#### 核对别名和来源

用 `global-jr deps` 找全局别名，再用 `global-jr deps engine` 查详情。本例别名 `alias` 是 `engine`，发行名 `name` 是 `just-run`。`source: first` 只说明锁定来源。

用 `global-jr inspect "$JR_HOME/jr.yaml"` 查看 `plugins.engine`。未设置 `JR_HOME` 时改用 `global-jr inspect ~/.jr/jr.yaml`。输出可能含私有绑定。

- 已声明发行清单地址或显式写了 `source`，且有匹配的 `jr.lock`：可按下列步骤换源。`use` 会拒绝与声明冲突的来源。
- 按名声明但没写 `source`：不能直接准备候选。获准后用 `global-jr use engine --source first` 把当前源写入声明，再用 `inspect` 核对。指定该发行版的 `install` 只会预取。

#### 准备候选与只读预览

首个参数填全局别名 `engine`。按名准备时，`--prepare` 填[新源](#默认目录与自定义源) `mirror` 中的发行名 `just-run`，可加精确版本。获准后取件到缓存，保留原绑定和链接：

```sh
global-jr switch-source engine --prepare just-run@0.4.0 --source mirror
```

按名切换会固定选中的精确版本。若直接指定发行清单，改用 `global-jr switch-source engine --prepare ./mirror/just-run/jr.yaml`。

将返回的 `candidate` 路径存入同名变量，在同一 `JR_HOME` 只读预览。预览不下载、不运行项目代码：

```sh
global-jr switch-source engine ./app --candidate "$candidate"
```

`./app` 是位置参数，可列多个项目根目录或省略。项目只用于核对，不改项目锁。不要传 `--in`，写成 `-- --in` 会把 `--in` 当作项目目录。

- 比对 `before`、`after` 的来源、版本和目录。看 `commands`、`actions` 的 `added`、`removed` 和 `provider`（同名换提供方）。即使同版，也要核对入口和摘要。
- 逐条看 `links`：`retarget` 改指、`remove` 撤下、`none` 不部署，切回时还有 `restore`。有 `blocked` 时不给确认值，先[核对归属](commands.md#重建旧链接)。
- 看 `projects`：`runtime` 将项目及其锁定提供方要求的宿主版本与换源前后的 JR 比较。只有导出 `jr` 的 `just-run` 才提供可比较的版本。
  `providers` 的 `status` 核对声明与锁，`constraint` 只比较具名发行版的版本范围。

`match` 只代表该项匹配。遇到 `conflict`、`unknown`，或重要调用方在 `unassessed` 范围内时，先另行核实。

#### 确认与切回

获准执行整份变更后，将本次的 `token` 存入变量 `token`，原样重传预览参数：

```sh
global-jr switch-source engine ./app --candidate "$candidate" --confirm "$token"
```

JR 在[全局安装互斥](dependencies.md#同一全局环境的写入冲突)下重验，再撤旧链、保存声明和锁、建新链。期间[直链会短暂缺失](commands.md#换版时找不到命令)。确认过期须重新预览。

成功后保留 `backup` 和 `rollback`，重查 `deps`，在新终端核对实际命令和输出。更换 JR 时在项目外对已部署的入口运行 `jr check` 或 `global-jr check`，比对 `entry` 和目标目录。

**切回**：将 `rollback` 存入同名变量。先执行第一行，核对原来源、版本和因导出消失而要补回的短命令。换用本次的**新确认值**，获准后才执行第二行。

```sh
global-jr switch-source engine ./app --rollback "$rollback"
global-jr switch-source engine ./app --rollback "$rollback" --confirm "$token"
```

可捕获的失败会尝试[逆序恢复](dependencies.md#移除依赖与处理失败)。进程中断或提示恢复未完成时，保留现场与外来文件，先[核对换源记录](dependencies.md#核对换源记录)。

## 按锁恢复

锁记录来源、精确版本、平台、导出、依赖和制品摘要。首次选版优先当前平台（如 `win32-x64`），其次是发行方提供的 `default`。

1. 换机时准备匹配目标平台的锁。目录源按源名和源内相对路径记录，在新机器配置同名目录源。HTTPS 源按锁中的清单地址恢复，不重新查索引。
2. 备齐锁定制品。使用 `versions` 索引时，制品和子依赖的相对地址以各自的版本清单为准。缺件先检查锁定源中的对应路径，JR 不会改查后备源。
3. 在使用方执行 [`global-jr install --in . --frozen-lockfile`](dependencies.md#恢复已有依赖)。核对 `global-jr deps --in .` 中的实际版本和来源。

首装和按锁恢复都会逐层还原[作者随版交付的数据](../../build/docs/artifacts.md#哪些清单数据会交付)。JR 在写入该版缓存清单前检查[公开动作声明和契约](../../actions/docs/contracts.md#动作字段)。检查失败时，使用方保留原锁。

要核对顶层字段、自定义导出组或入口和绑定的附加数据，打开[安装结果](dependencies.md#核对安装结果)中 `manifests` 指向的 `jr.yaml`，不要只看入口摘要。
使用方自己的[绑定配置](dependencies.md#清单里的哪些内容会改)留在使用方清单。

父项目升级时，JR 仍按原锁核对来自同一位置、版本和平台的子项目。改绑别名、改变依赖层级或清空本机缓存都不能替换同版内容。即使只改附加数据也要给对应项目升版。已有旧锁见[兼容说明](../../../docs/releases/upgrade.md#沿用旧版发行锁)。

## 制品内容仓

`JR_HOME/artifacts/sha256/<摘要>` 按内容保存制品。安装时先核对 SHA-256；已有匹配的内容时，其他项目或版本可直接复用，不必重新下载。

`JR_HOME/cache/` 中各版本保留自己的清单、相对路径和依赖关系，用只读硬链接共享文件。内容相同不会合并版本锁，也不会改变选版。

请勿直接修改共享文件。遇到缺失或摘要不符，确认锁定来源可用后，在使用方重新执行 `global-jr install --in .`，或用 `global-jr install` 恢复全局依赖。
安装会校验可复用的文件，必要时从来源重新取件；摘要仍不符时停止。

## 默认目录与自定义源

没有 `JR_HOME/sources.yaml` 时，依次查两个**本机目录**：`local`（`sources/local`）、`official`（`sources/official`）。
按名称安装时，`<源目录>/<项目名>/jr.yaml` 可直接声明 `artifacts`，也可提供指向各版发行清单的 `versions` 索引。

用 `JR_HOME/sources.yaml` 替换整个默认列表。源名唯一，`path` 相对配置文件解析，`url` 指向受信的 HTTPS 静态索引，二选一。以下网址为占位示例：

```yaml
sources:
  - {name: local, path: sources/local}
  - {name: mirror, url: https://example.invalid/catalog/index.yaml}
```

HTTPS 索引按项目名提供相对发行清单路径：

```yaml
plugins:
  stamp: releases/stable/jr.yaml
```

`jr` 下载索引后在本地查找项目名。上例命中后读取该站的 `/catalog/releases/stable/jr.yaml`，再按清单取件。

首次按名称查找，只在当前源未收录项目时继续。首个命中决定来源，清单无效、版本不匹配、项目名或摘要不符都会停止。更新沿用锁定的源名，调整顺序不影响已选来源。

`install` 和 `use` 的 `--source` 只用于按名称选源，指定后只查该源，不能与已声明的源冲突。私有源缺项时先核对来源，不要擅自改查公共源。

## 从作者目录安装

要固定受信源码的一个发行版，先在作者目录[恢复依赖](dependencies.md#恢复已有依赖)，准备 Bun 和带构建能力的 `global-jr`。将 `JR_HOME` 放在目录外。清单须声明 `name`、精确的 `version`、`description` 和公开入口。

以下命令在作者目录运行。先确认获准执行作者代码和写入目标，按目的选择：

| 目的 | 命令与效果 |
| --- | --- |
| 构建并在本机发布 | `global-jr install .` 用 Bun 构建，保存到 `JR_HOME/authors/` 并准备缓存，保留使用方声明和锁 |
| 发布并全局启用 | `global-jr use .` 在上述操作后启用 |
| 联调时跟随源码 | [`global-jr add .`](dependencies.md#直接使用源码和包) |
| 恢复当前项目依赖 | `global-jr install --in .` |

前两种使用内置构建和发布插件，遵循 [`buildRuntime.<命令>.file`](../../build/docs/standalone.md#输出文件与入口选择)，会运行[资源准备动作](../../build/docs/resources.md#随项目交付资源)。例如从 JR 源码目录安装会得到共享的 `just-run.min.mjs` 和本版资料。

固定本机新版本前，JR 检查为项目和各层依赖生成的缓存清单能否解析和展开。若此时因超限报“无法生成安装清单”，精简待发布的声明后可用同一版本号重试。

已固定的发行内容不能同版替换。`use .` 不跟随源码修改。要更新，先升版，再从同一作者目录执行 `use .`，用 `global-jr deps <别名>` 核对。按锁恢复无需重新构建。

这两种方式跳过自定义 `commands.build` 和 `commands.publish`。需要它们时先[自行构建与发布](../../build/docs/artifacts.md#构建与发布)，再[启用发行清单](#指定发行清单)。
