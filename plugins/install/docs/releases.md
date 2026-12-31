# 使用 JR 发行版

`global-jr` 的 `install`、`use`、`update` 默认管理全局依赖，加 `--in .` 管理[当前项目](dependencies.md#选择使用方)。

- 首次启用：用 `use` [按名选源](#按名称安装)或[指定清单](#指定发行清单)，缺件会下载。部署命令见[全局启用 JR](commands.md#全局启用-jr)。
- 已有声明：[恢复依赖](dependencies.md#恢复已有依赖)或[按锁恢复](#按锁恢复)。
- 同源换版：可先[预取](#预取发行版)、[临时试用](#临时试用)，再[持久切换](#持久切换)。
- 全局别名换源：[`switch-source` 准备、预览、确认与切回](#更换发行源)。
- 选择 JR 宿主：[按次指定](../../launcher/docs/managed.md#按次指定版本和环境)或用 [`jr-admin` 切换受管默认版](../../launcher/docs/managed.md#切换与回退默认版)。具名实例下次启动按全局绑定选版。

## 预取发行版

`install` 指定发行版只预取；指定包别名可能换版，指定[作者目录](#从作者目录安装)会构建并发布。

- 发行名和源名：`global-jr install stamp --source local`
- 已声明的别名和版本：`global-jr install marker@2.0.0 --in .`
- 发行清单：`global-jr install ./feed/jr.yaml --in .`

预取备齐制品和运行依赖，保留声明、锁和链接，不运行目标项目的安装脚本。核对 `name`、`version` 和 `manifests` 中的本机清单路径。

## 按名称安装

用 [`global-jr deps stamp --source local`](../../manager/docs/query.md#查询发行源) 查发行名、来源和版本。全局启用二选一：

- `global-jr use stamp`：首次按[源顺序](#默认目录与自定义源)查找，优先复用该源已下载的匹配版。选中 `1.2.0` 时写入 `^1.2.0`。
- `global-jr use stamp@1.2.0 --source local`：指定来源并固定版本。

用 `global-jr deps stamp` 核对版本和来源。另取别名先[声明](#在本地项目中按名称声明依赖)。

## 指定发行清单

并排准备完整发行源 `feed/` 和项目 `app/`（`jr.yaml` 只写 `plugins: {}`）。二选一：

- `global-jr use ./feed/jr.yaml --in ./app`：路径相对工作目录，首次按发行名绑定。省略 `--in ./app` 则全局启用。
- `app/jr.yaml` 写 `plugins: {marker: ../feed/jr.yaml}`：路径相对使用方清单。在 `app/` 运行 `global-jr install --in .`。

在 `app/` 用 `global-jr deps --in .` 核对别名和版本。保留发行源；再次 `use` 同一清单沿用匹配锁，要重读清单用 [`update`](#持久切换)。

清单须描述制品或索引，不能与 `--source` 并用。源码用[直接引用或 `add`](dependencies.md#直接使用源码和包)。

## 在本地项目中按名称声明依赖

在使用方 `jr.yaml` 中为 `stamp` 取别名 `marker`：

```yaml
plugins:
  marker: {release: stamp, version: ^1.2.0, source: local}
```

运行 `global-jr install --in .`，用 `global-jr deps marker --in .` 核对 `alias`、`name` 和版本。见[调用示例](../../../examples/project-versions.md)。

- 同名且未指定源可简写 `stamp: ^1.2.0`。开发专用在 `release` 同级加 [`dev: true`](../../../docs/composition/manifest.md#运行依赖与作者命令)。
- 旧键 `project` 仍可读，安装不改名。只换成 `release` 可沿用原锁，不能并写。
- [发布给下游](../../build/docs/artifacts.md#构建与发布)的发行依赖须用清单地址。

## 安装与选版

命令和动作共用发行版本。项目用 `jr.yaml` 同级的 `jr.lock`，全局用 `JR_HOME/jr.lock`，分别锁定版本。
按名声明时，`^1.2.0` 允许从 `1.2.0` 起在同一主版本内更新，`~1.2.0` 限于 `1.2.x`，`1.2.0` 固定版本，省略范围可跨主版本。

### 临时试用

JR 发行依赖有匹配锁时，`--version` 可选同源已下载的精确版，不改声明、锁或公开入口，也不传给子项目。pnpm 包不适用。

- [`search --from`](../../manager/docs/search.md#限定范围)、[`show --from`](../../manager/docs/query.md#选择查询范围) 和 [`exec`](../../manager/docs/query.md#调用直接依赖的命令) 须显式传 `--in`，只写版本号（如 `--version 2.0.0`），放在 `exec` 的 `--` 前。
- 不带 `--from` 的 `show`、`preview`、`run` 用 `--version marker@2.0.0`。`jr` 在项目命令前加同一参数。只有一个直接依赖时可省略 `marker@`。

在[双版本示例](../../../examples/project-versions.md#试用并切换项目版本)的 `app/` 执行 `global-jr run --version marker@2.0.0 request.yaml`，`result.v` 应为 `2`；去掉选版参数仍为 `1`。

### 持久切换

用 `global-jr deps marker --in .` 核对别名、来源和版本。检查约束，保留原声明、锁和制品。
全局换版用全局别名，去掉 `--in .`。期间[直链可能短暂缺失](commands.md#换版时找不到命令)。

| 目标 | 操作 |
| --- | --- |
| 固定具名依赖 | `global-jr use marker@2.0.0 --in .`。省略 `@版本` 优先沿用匹配锁 |
| 按约束更新 | `global-jr update marker --in .`。具名依赖取锁定源中符合约束的最高版，路径依赖重读原清单 |
| 允许具名依赖越界 | `global-jr update marker --in . --latest`。越界时精确版本改为所选版，范围改为从所选版起算的 `^` 范围 |

**`update` 省略别名会更新全部依赖，含 pnpm 包**。路径依赖不能用 `use 别名@版本` 固定；改绑清单先[核对来源](#更换发行源)。

比对[安装结果](dependencies.md#核对安装结果)的 `previousVersion` 和 `version`，重查 `deps`，去掉 `--version` 复跑。失败先[复核锁和版本](dependencies.md#移除依赖与处理失败)。[托管动作另行换版](../../../docs/composition/tools.md#托管动作换版)。

### 更换发行源

`switch-source` 只改当前 `JR_HOME` 的全局绑定。项目换源请编辑项目声明，再[更新该别名](#持久切换)。

**JR 自身换源**：用独立于旧链接的受信新版入口[准备会话函数](../../launcher/README.md#临时使用两个命令)，核对 `global-jr switch-source --help`。
[具名实例下次启动](../../service/docs/operations/instances.md#第一次启动)需要该 Home 唯一导出 `global-jr` 的 `just-run` 发行绑定，先[核对兼容性和备份](../../service/docs/operations/recovery.md#升级和回退)。

换源不改受管默认版，不重启服务，切回也不恢复业务数据。

#### 核对别名和来源

1. 用 `global-jr deps` 找全局别名，`global-jr deps engine` 查详情。别名 `alias: engine`，发行名 `name: just-run`。`source: first` 只说明锁定来源。
2. Bash 用 `global-jr inspect "$JR_HOME/jr.yaml"` 查 `plugins.engine`。未设置 `JR_HOME` 时用 `global-jr inspect ~/.jr/jr.yaml`。输出可能含私有绑定。
3. 须显式声明清单地址或 `source`，且有匹配的 `jr.lock`。`use` 拒绝与声明冲突的来源。
   按名声明未写 `source` 时，获准后用 `global-jr use engine --source first` 写入当前源，再用 `inspect` 核对。指定发行版的 `install` 只预取。

#### 准备候选与只读预览

首个参数填全局别名。准备候选会写缓存，可能联网，保留原绑定和链接。获准后二选一：

- 按[新源](#默认目录与自定义源)中的发行名：`global-jr switch-source engine --prepare just-run@0.4.0 --source mirror`。版本可省，切换时固定精确版。
- 按清单地址：`global-jr switch-source engine --prepare ./mirror/just-run/jr.yaml`。

把返回的 `candidate` 路径存入同名变量。同一 `JR_HOME` 下只读预览，不下载、不运行项目代码：

```sh
global-jr switch-source engine ./app --candidate "$candidate"
```

`./app` 是相对工作目录的位置参数，可列多个项目根目录或省略。项目只用于核对，不改项目锁。不要传 `--in`，`-- --in` 会把 `--in` 当作项目目录。

- 比对 `before`、`after` 的来源、版本、约束和目录。查 `commands`、`actions` 的 `added`、`removed` 和 `provider`（同名换提供方）。即使同版也要核对入口和摘要。
- 逐条查 `links`：`retarget` 改指、`remove` 撤下、`none` 不部署。`blocked` 时不给确认值，先[核对归属](commands.md#重建旧链接)。
- 查 `projects`：`runtime` 比对项目及锁定提供方的宿主要求与新旧 JR 版本，只有导出 `jr` 的 `just-run` 可比。
  `providers` 的 `status` 核对声明与锁，`constraint` 只在发行名匹配时比较具名依赖的版本范围。

`match` 只代表该项匹配。遇到 `conflict`、`unknown` 或 `unassessed` 涉及重要调用方，先另行核实。

#### 确认与切回

整份变更获准后，将预览的 `token` 存入同名变量，原样重传预览参数：

```sh
global-jr switch-source engine ./app --candidate "$candidate" --confirm "$token"
```

JR 在[全局安装互斥](dependencies.md#同一全局环境的写入冲突)下重验，再撤旧链、保存声明和锁、建新链。期间[直链会短暂缺失](commands.md#换版时找不到命令)。确认过期须重新预览。

换源和切回都要核对 `applied: true`，保留 `backup` 和 `rollback`。重查 `global-jr deps engine`，在新终端核对实际命令和输出。
更换 JR 时在项目外对已部署入口运行 `jr check` 或 `global-jr check`，比对 `entry` 和目标目录。

**切回**：把 `rollback` 存入同名变量，运行 `global-jr switch-source engine ./app --rollback "$rollback"` 重新预览。

核对原来源、版本和 `restore`（补回因导出消失而撤下的直链）。获准后把**切回预览**的 `token` 赋给 `backToken`：

```sh
global-jr switch-source engine ./app --rollback "$rollback" --confirm "$backToken"
```

可捕获的失败会尝试[逆序恢复](dependencies.md#移除依赖与处理失败)。中断或恢复未完成时保留现场与外来文件，先[核对换源记录](dependencies.md#核对换源记录)。

## 按锁恢复

`jr.lock` 记录来源、精确版本、平台、导出、依赖和制品摘要。首次选版优先当前平台，其次是 `default`。

1. 换机须用匹配平台的锁。目录源按源名和相对路径定位，配置同名源；HTTPS 源按锁中地址恢复，不重查索引。
2. 缺件查锁定源，不改查后备源。`versions` 索引中，制品和子依赖的相对地址以各自的版本清单为准。
3. 在使用方运行 [`global-jr install --in . --frozen-lockfile`](dependencies.md#恢复已有依赖)，用 `global-jr deps --in .` 核对版本和来源。

首装和恢复都逐层还原[随版数据](../../build/docs/artifacts.md#哪些清单数据会交付)。写缓存清单前核对[动作契约](../../actions/docs/contracts.md#动作字段)，失败保留原锁。
附加数据查 [`manifests`](dependencies.md#核对安装结果) 指向的清单，使用方配置查[原绑定](dependencies.md#清单里的哪些内容会改)。

同位置、版本和平台的子项目仍按原锁核对。改别名、换层级、升级父项目或清缓存都不能同版替换；只改附加数据也要升版。见[旧锁兼容](../../../docs/releases/upgrade.md#沿用旧版发行锁)。

## 制品内容仓

`JR_HOME/artifacts/sha256/<摘要>` 按 SHA-256 校验、跨项目和版本复用制品。`JR_HOME/cache/` 用只读硬链接共享文件，各版清单、路径和依赖独立。

勿修改共享文件。缺件或摘要不符，确认锁定源可用后运行 `global-jr install --in .`（全局去掉 `--in .`），重新校验并按需取件，摘要仍不符则停止。

## 默认目录与自定义源

默认依次查 `JR_HOME` 的 `sources/local`、`sources/official` 两个本机目录。`<源目录>/<发行名>/jr.yaml` 声明 `artifacts` 或 `versions` 索引。

`JR_HOME/sources.yaml` 替换整个列表，换源时保留旧源。源名唯一，`path`（相对配置文件）和 `url`（受信 HTTPS 索引）二选一：

```yaml
sources:
  - {name: first, path: ../first}
  - {name: mirror, path: ../mirror}
```

HTTPS 索引按发行名给相对路径。如 `/a/index.yaml` 中的 `plugins: {stamp: stable/jr.yaml}` 指向 `/a/stable/jr.yaml`。

首次查找仅在未收录时继续；首个命中的清单、版本、项目名或摘要不符就停止。更新沿用锁定源名，不受顺序影响。
`install`、`use` 按名指定 `--source` 时只查该源，不能与声明冲突。私有源缺项先核对，勿擅自改查公共源。

## 从作者目录安装

获准执行受信源码和写入后，在作者目录[恢复依赖](dependencies.md#恢复已有依赖)。准备 Bun 和能构建的 `global-jr`，将 `JR_HOME` 放在目录外。清单须有 `name`、精确 `version`、`description` 和公开入口。

- `global-jr install .` 构建并发布到 `JR_HOME/authors/`，准备缓存，保留声明和锁。恢复当前项目用 `global-jr install --in .`。
- `global-jr use .` 还会全局启用。要跟随源码，改用 [`global-jr add .`](dependencies.md#直接使用源码和包)。

`install .` 和 `use .` 遵循 [`buildRuntime.<命令>.file`](../../build/docs/standalone.md#输出文件与入口选择)，运行[资源准备动作](../../build/docs/resources.md#随项目交付资源)。
两者跳过 `commands.build` 和 `commands.publish`。需要时先[自行构建发布](../../build/docs/artifacts.md#构建与发布)再[启用清单](#指定发行清单)。

固定前检查各层缓存清单能否解析和展开。因超限报“无法生成安装清单”时，可精简声明后同版重试。
固定后更新须升版，在原目录执行 `global-jr use .`，用 `global-jr deps <别名>` 核对。按锁恢复无需重建。
