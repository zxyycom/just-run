# 将 JR 或应用安装到指定目录

已有交付包，先核对[目标平台](#目标平台与可移植性)，在目标机准备 Node.js 24.18+。首次安装选择空目录或新路径；已有受管安装时，按[原地升级](#在原位置升级)保留现场设置和数据。

在打包机上[制作应用包或纯 JR 包](#制作应用包)，按[交付内容](#作者如何声明可移植性)判断能否跨平台分发。

## 选择安装来源

本地交付包无需联网、pnpm、源项目或全局 JR。只运行从受信渠道取得、已核对来源的安装器和交付包。包内摘要用于发现文件损坏，不能证明发布者身份。

### 安装 JR

优先用本地 `just-run.install.mjs`，按[首次安装](../../../README.md#第一次运行)核验并试跑。只有 `just-run.min.mjs` 时可[直接运行](../../../docs/composition/tools.md#运行-jr)，它不是安装器。

有完整 JR 发行源时，保留清单与制品的相对位置。以解压到 `./feed/` 的发行 ZIP 为例，用版本目录里的 `install.mjs` 从顶层清单安装。把 `<版本>` 换成实际目录名：

```sh
node "./feed/<版本>/install.mjs" --source ./feed/jr.yaml --dir ./tools/jr
cd ./tools/jr
node ./just-run.min.mjs check
```

`--source` 也接受受信的 HTTPS 清单。核对 `ok` 为 `true`、`entry` 位于安装根、`readme` 指向本版 README。接着可[临时使用两个命令](../../launcher/README.md#临时使用两个命令)，无需全局绑定。

### 安装应用

在交付包所在目录运行以下命令。安装只准备文件，不启动服务或接入项目。应用允许现场覆盖时，首次安装可加 `--port 7311 --data scratch`。

```sh
node ./app.install.mjs --dir ./app
```

另有独立安装器时，可用 `node ./install.mjs --from ./app.install.mjs --dir ./app`，或将 `--from` 的值换成受信包的 HTTPS 地址。
此时由独立的 `install.mjs` 解包。本版安装器支持[格式 1 和 2](#目标平台与可移植性)。

若旧的独立安装器报“通用归档包含受限文件”，且指向大型 `package.json` 或 `pnpm-lock.yaml`，改用受信包自带的入口安装。仍报错时，按文件检查[平台限制](#作者如何声明可移植性)。

应用的 JR 位于 `jr/`，业务清单、资源和 Node 依赖位于 `project/`。`defaults/` 是随包默认值，`settings/` 和数据目录归现场管理。从任意工作目录都可以按路径调用应用根的 [`start.mjs`](#启动接入和调整)。

## 目标平台与可移植性

安装根的 `manifest.json` 记录产品身份、平台要求、最低 Node 版本和受管文件。
核对 `files` 下的相对路径与 `hash`；可识别的组件另列 `component.name` 和 `component.version`。
应用启动前会复查文件。归档保留包内权限，发行清单安装按目标机的文件创建权限写入。

核对其中的 `format` 和 `platform`：

| `format` | `platform` | 安装范围 |
| --- | --- | --- |
| `1` | 具体组合，如 `linux-x64` | 仅记录的系统和架构 |
| `2` | `any` | 系统和架构不限，仍须满足运行依赖要求 |

首次安装、升级验收新版和启动应用时，JR 核对项目、随版库和实际安装的 Node 包在 `package.json` 中声明的 `engines.node`、`os` 和 `cpu`。这也包括本地模块导入链用到的嵌套包。要求不符会阻止操作。

## 启动、接入和调整

用 `node ./app/start.mjs jr show --in .` 查看安装版项目。把 `show --in .` 换成其他命令即可调用随包 JR，工作目录固定为安装根的 `project/`。

有[服务默认配置](#随应用交付服务默认配置)时，先查现场配置，再前台启动：

```sh
node ./app/start.mjs settings
node ./app/start.mjs
```

`values` 列出有效值，`sources` 中的 `default` 来自随包默认，`site` 来自现场覆盖。端口为 1–65535，数据目录是安装根下独立的目录名，默认 `data`。
服务进程的 `JR_APP_DATA` 指向该目录。首次启动创建本机管理身份，请限制安装目录权限。

在另一终端按[预览与接入](../../service/docs/operations/attachments.md#选择实现与换版)核对动作、版本及修订，确认后再授权。将其中的 `global-jr` 换成 `node ./app/start.mjs jr`，并为服务和批次命令指定本机配置的绝对路径。以默认数据目录为例：

```sh
node ./app/start.mjs jr service health --config /path/to/app/data/.jr-instance/service.json
```

请求中的项目路径用安装版 `project/jr.yaml` 的绝对路径；更换了数据目录也要相应调整 `--config`。切换数据目录时需另行迁移原有数据。

停止服务后，可用 `node ./app/start.mjs settings set port 7311` 修改端口，或用 `node ./app/start.mjs settings unset port` 单独撤销。复查后重新启动。

## 在原位置升级

先备份现场文件和数据，停用该目录的进程，确认没有其他写入者。指定同一产品的新版本和原安装根：

```sh
node ./next.install.mjs --dir ./app --upgrade
```

用 `--source` 或 `--from` 安装时也可加 `--upgrade`。安装器按 `manifest.json` 核对归属，替换受管文件、移除退役文件，保留用户文件、现场设置和数据。

升级时按旧清单核对原目录的平台和文件完整性，按新版依赖判断能否切换。旧包不再兼容当前 Node.js 时仍可换成兼容版。

- 已存状态时保持 `state` 文件名不变。数据迁移按[恢复约定](../../service/docs/operations/recovery.md#升级和回退)另行处理，重启和接入换版由管理员确认。
- 身份不符、文件冲突、校验失败或新版不接受旧覆盖时，保留清单，按诊断处理。

若切换期间意外中断，保留相邻的 `<安装根>.jr-upgrade/`。确认进程均已停止并备份现状后，核对原路径及其中的 `previous/`；
仅在原路径缺失且已确认旧版完整时将 `previous/` 恢复到原路径。不要用残留的暂存目录覆盖现有安装。

## 制作应用包

只处理受信项目。用 `global-jr bundle --help=cli` 核对参数。下例使用内置实现，指定 `--in` 前先确认项目是否[自定义了打包请求](../../distribution/README.md#用已有制品制作离线包)。

1. 把含 `build.json`、主入口和全部资源的 [JR 完整构建](../../../docs/development/build.md#独立构建-just-run)放在 `./dist`。安装目录和解压后的发行源缺少构建记录。
2. 打包应用时，在 `./my-project/jr.yaml` 声明名称和精确版本，核对[项目内容](#收集项目内容)及[可移植性声明](#作者如何声明可移植性)。分析 JS 模块需 Bun。
3. 选择一条命令，输出到新文件。打包和解包都在内存中处理整个归档，预留未压缩内容和编码副本所需的空间。

```sh
# 应用及随包 JR；交付服务时另加 --config
global-jr bundle ./app.install.mjs --jr ./dist --in ./my-project

# 只交付 JR
global-jr bundle ./just-run.install.mjs --jr ./dist
```

打包时，JR 核对 `--jr` 目录中 `install.mjs` 的兼容标记。若报“安装器不兼容”，即使产品版本号相同，也要用与打包命令配套的源码重新构建完整 JR。

### 收集项目内容

用 `resources` 路径数组列出随包资源。清单用 `settings: ./options.json#/settings` 这类引用时，在同一清单中声明 `resources: [options.json]`。
交付的是整份文件，逐项排除凭据、现场配置、缓存和任务状态。

打包时按交付副本检查[清单解析和展开](../../dsl/docs/requests.md#文件格式)。缺少引用文件、改写后引用失效或超限时，打包停止。即使引用仍能展开，动作也须指向已核对的模块。
`defs` 中未挂载的片段仍须能展开并读到引用的数据文件，但不必仅为这些片段提供调用目标。

- **本地项目**：应用和本地插件的清单副本保留运行入口及公开命令树，移除顶层作者字段 `commands`。默认排除 `dev: true` 的绑定，显式选入时移除 `dev` 标记。
  根动作从子清单取值时，若移除 `commands` 并内联后相对路径指向别处，改在根动作中写明路径，如 `module: ./parts/echo.yaml`。
- **命令片段**：用 [`别名#/defs/...`](../../../docs/composition/commands.md#选择挂载范围) 挂载时，JR 沿保留的本地项目绑定逐层按命令语法展开片段。交付前后的调用声明须一致。
  JR 按提供方清单的位置收集片段直接调用的模块和 YAML 请求。若内联后路径指向别处，在提供方的片段中用 `call` 写明相对路径。
- **JR 发行依赖**：先在项目中[按锁恢复](../../install/docs/releases.md#按锁恢复)。打包按根项目 `jr.lock` 核对已安装制品，只在副本中把依赖改为指向 `.jr-releases/` 下的快照。
- **Node 依赖**：按[准备生产依赖](#准备生产依赖)备齐独立锁、本地包和离线存储。Python、FFmpeg 等外部工具由接收方按功能另备。

核对发行快照时，看每层 `release.json` 中的发行名、版本、平台和摘要。快照的 `jr.yaml` 补入资源列表、将子依赖指向本地副本后，须能独立解析和展开。
它保留发行声明和绑定的附加数据，其中的 `source` 和 `platform` 是作者声明，不代表锁定来源和平台。

### 作者如何声明可移植性

- **纯 JR**：打包时从完整构建的 `build.json` 读取 `deliveryPortable: true`；从发行清单安装时，所选版本须声明该字段为 `true` 且选中 `default` 制品。
- **应用**：确认入口、生产依赖和文件布局均可移植后，在项目根 `jr.yaml` 声明 `deliveryPortable: true`。随包 JR 的完整构建也须声明可移植。
  随包插件可省略该字段；清单展开后明确声明 `false` 时，整个应用仍限定平台。

声明齐全且交付内容通过检查才生成[格式 2](#目标平台与可移植性)。普通 UTF-8 文本按内容检查，例如 SQL 文件和无后缀文本适用相同条件。
清单按用途识别：仅供复制的 `fixtures/jr.yaml` 按资源验摘要；插件引用的清单即使改名或同时列入 `resources`，也须通过清单检查。

原生模块、符号链接、按平台选版的发行快照、无法确认的二进制内容或随包生产锁中的平台限制都会保留平台约束。即使受限的可选包并未安装，锁也会影响可移植性；运行时只核对实际交付的包。

Node 包清单 `package.json` 或生产锁 `pnpm-lock.yaml` 超过 1 MiB 本身不限制平台。若 JR 清单还从中取值，整份被引用文件也须满足 [JR 数据文件的限制](../../dsl/docs/requests.md#文件格式)。
应用根没有 `package.json` 时，仅作样本随包复制的 `pnpm-lock.yaml` 按普通资源检查。

用同一份制品在每个目标环境试装并运行，实测动态加载、系统库和外部命令等运行条件。

### 随应用交付服务默认配置

在打包机创建 `./my-project/service.yaml` 作为默认配置。`--config` 相对 `--in` 指定的项目目录解析：

```yaml
listen: 127.0.0.1:7310
state: jobs.json
site: [port, data]
```

`state` 是数据目录下的 JSON 文件名。需要额度时可加 `init: {limits: {cpu: 2}}`。只有 `site` 列出的字段可以在现场修改；不填时都不可调。服务身份与接入授权由现场管理。

```sh
global-jr bundle ./app.install.mjs --jr ./dist --in ./my-project --config service.yaml
```

### 准备生产依赖

应用根目录有 `package.json` 时，准备 pnpm 11.9.0 和该项目独立的 `pnpm-lock.yaml`（`lockfileVersion: '9.0'`，`importers` 只有 `.`）。
打包从 pnpm 本地存储和锁定的本地包离线恢复生产依赖。

本地插件包放在项目根内，例如执行 `global-jr add ./tool.tgz --in .`，保留原包、锁和[随版包来源](../../install/docs/dependencies.md#pnpm-与工作区)。
打包机核对锁定的本地或随版 `.tgz` 时需要系统 tar。每个包的 `package/package.json` 解压后限 4 MiB。

不用某项可选功能时，在**消费项目根目录**的 `pnpm-workspace.yaml` 按精确包名点名省略依赖：

```yaml
ignoredOptionalDependencies:
  - "@example/optional-feature"
```

修改名单后，在消费项目执行 `pnpm install --no-frozen-lockfile`，更新锁并准备其余依赖。打包核对配置与锁中的名单一致。
要省去 JR 包引用的实现，声明该引用的项目须同时[标记可选绑定](../../../docs/composition/manifest.md#公开入口与依赖)，并在 `optionalDependencies` 中列出该包；最终由消费项目的锁决定是否省略。

在[离线打包动作](../../distribution/README.md#用已有制品制作离线包)中，用 `bindings` 按根项目的直接别名选入开发绑定（`include`）；普通包引用用 `include` 或 `omit` 核对交付结果。

选入的发行依赖按原锁交付，普通可选包只有按锁省略时才能缺席。`bindings` 不改源锁，所填选项与实际恢复结果不符时停止打包。

排除开发绑定只影响交付清单。包是否交付还要看声明：

- `dependencies` 或 `optionalDependencies` 中的包仍按生产锁交付，供其他绑定或源码使用。
- 仅在 `devDependencies` 中声明的包默认不交付。显式选入时，打包器在隔离副本中用 pnpm 离线生成交付锁，并核对保留的锁定依赖不变。源清单和源锁不改。

打包接受独立项目的锁，不运行安装脚本，也不接收工作区成员或外部目录链接。若有 `pnpm-workspace.yaml`，其中只允许 `ignoredOptionalDependencies` 和 JR [随版包](../../install/docs/dependencies.md#pnpm-与工作区)的精确版本 `overrides`。
