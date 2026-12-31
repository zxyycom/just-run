# 验证入口声明、调用与安装

[准备源码环境](../development/setup.md#从本仓运行)后，在 JR 根目录运行。只查清单和分派时，按[领域补验](strategy.md#选择检查)或单独运行 `node --test tests/projects/command-tree.test.ts`。需要实际执行示例、构建或安装时，先[隔离现场](strategy.md#隔离与证据)，再选相应专项。

## 从清单到调用

| 要查什么 | 常规测试 |
| --- | --- |
| 找到了哪个依赖或入口？ | [最近清单、公开范围与组合输入](../../tests/projects/project.test.ts) · [跨项目挂载](../../tests/projects/mounts.test.ts) · [依赖与公开入口查询](../../tests/installation/discovery.test.ts) |
| 只在本项目使用依赖时如何点名？ | [本地与全局、临时选版、帮助和参数转交](../../tests/projects/dependency-command.test.ts) · [书目工具的三层对照](../../examples/command-tree/README.md#书目工具直接调用) |
| 单独消费入口要装什么？ | [独立命令](../../tests/projects/independent-command.test.ts) · [查声明、绑定与执行](../../tests/projects/actions-independent.test.ts) · [按地址连接](../../tests/service/remote-client.test.ts) · [能力匹配、Manager 与 Launcher 的生产依赖](../../tests/installation/manager-independent.test.ts) |
| 哪些入口不应加载动作模型？ | [清单与无调度任务展开](../../tests/execution/document.test.ts) · [设置声明校验](../../tests/projects/settings-boundary.test.ts) |
| 查声明要加载什么？ | [声明查询与执行隔离](../../tests/projects/declarations-boundary.test.ts) · [本地清单引用和业务数据的区别](../../tests/projects/declaration-references.test.ts) · [旧制品分别恢复公开入口、原声明和绑定来源](../../tests/projects/descriptions.test.ts) |
| 分派作者请求时检查哪些声明？ | [按名分派](../../tests/distribution/author.test.ts)只展开选中的作者命令，内置构建和发布仍检查完整清单；目录与调用槽位分别检查旧键冲突 |
| 回调依赖未安装时还能用哪些入口？ | [声明方选源、改挂、预览和实际取用](../../tests/projects/optional-package.test.ts) |
| 命令收到哪些参数？ | [声明诊断、帮助、分派与转发](../../tests/projects/command-tree.test.ts) |
| 文件和附件来自哪里？ | [同名文件、`baseDir`、stdin 冲突、1 MiB 边界与取消清理](../../tests/execution/inputs-invocation.test.ts) · [客户端对照：父子槽位、拒绝与交接](../../tests/service/client-boundary.test.ts) · [摘要去重、损坏补件与中断清理](../../tests/execution/inputs.test.ts) |
| 声明和回调在哪一步校验？ | [跨文件声明](../../tests/projects/manifest-dsl.test.ts) · [原生 `$ref`、槽位与回调双方校验](../../tests/execution/schema-inputs.test.ts) · [静态声明生成、预检与同键回调复用](../../tests/distribution/declarations.test.ts) |
| 请求怎样展开和执行？ | [不加载执行层读取文档](../../tests/execution/document.test.ts) · [合并规则和输入来源](../../tests/execution/requests.test.ts) · [预览、只读限制和恢复后的实际调用](../../tests/execution/local.test.ts) · [组合运行](../../tests/projects/composition.test.ts) |

定向加载和重复调用见[程序接口](runtime.md#项目与常驻应用)，进程内等待、取消和共池见[资源调度](scheduling.md#选择准入场景)。

### 核对插件设置

在 JR 根目录运行：

```sh
node --test tests/projects/settings-*.test.ts tests/distribution/settings.test.ts
```

- **发现与预检**：按 ID 和挂载名分别点查。同一声明多次挂载只列一次，来源歧义时拒绝写入。查询不运行插件、不取凭据；凭据只接受引用，拒绝明文且不回显输入。
- **取值与执行**：对照调用次数、值、来源和失败位置。未授权时零调用，工作目录同名动作不能接管。按[源码对照表](_resources/entrypoints/settings.md#定位源码失败)区分声明、合并、并发、复用和回调故障。Windows 上留意模拟编辑器的跳过项。

#### 验证随版设置包

准备 Bun，运行 [`node --test tests/integrations/settings-package.test.ts`](../../tests/integrations/settings-package.test.ts)。

从隔离目录导入 `@just-run/settings`、`/layers` 和 `/schema`，核对版本、依赖和类型声明。

- 同一制品的两份独立副本交替运行设置请求，第 65 层应在进入动作前被拒绝。
- 从包构建独立命令，移开临时作者目录后，与 Node 直接读取的结果对照：用户层质量 67，文件请求返回格式 `webp`，内联动作返回宽度 64。

#### 在完整发行版中复验

在源码目录外隔离用户目录、`JR_HOME` 和工作目录。按[模板、目录覆盖与改挂步骤](_resources/entrypoints/settings.md#在完整发行版中复验)对照 CLI 和随版 Node 的值与来源：本目录读到 `75 / directory`，另一项目改挂后读到 `90 / user`。

另查离线编辑器提示，以及撤销专属值后是否恢复共用来源。

### 核对公开声明和示例

[声明与示例脚本](../../tests/projects/capabilities.integration.ts)有两种运行方式：

| 验证目标 | 在 JR 根目录运行 | 观察点 |
| --- | --- | --- |
| 只读检查 | `node tests/projects/capabilities.integration.ts` | 输出项目数和公开入口数，检查示例形状，不执行示例 |
| 执行动作示例 | `node tests/projects/capabilities.integration.ts count transform` | 核对预览、示例错误位置和回调替换 |
| 对照源码与包 | `node tests/projects/capabilities.integration.ts package` | 需 pnpm 11.9.0、Bun 和 tar。先验直接依赖和下游挂载，打包并移开作者目录后再验插件包和独立命令 |

只读检查可追加 `--plugin <目录名>`，可重复点名[独立插件](../development/setup.md#维护独立插件)。执行示例时另起命令，不能带 `--plugin`。[mdpeek](integrations.md#原生命令对照)依赖外部制品，安装后再验声明。

### 对照源码与制品

以下专项都需要 Bun。核对命令输出和退出状态；预期拒绝的场景还要看业务是否执行、是否留下输出。

| 命令 | 观察点 |
| --- | --- |
| [`node tests/distribution/root-manifest.integration.ts`](../../tests/distribution/root-manifest.integration.ts) | 在临时副本重排插件实现、更新公开导出，改绑命令与选项。对照源码与制品构建另一项目，再移走源码、搬移发行目录并调用随版工具 |
| [`node tests/projects/structured-cli.integration.ts`](../../tests/projects/structured-cli.integration.ts) | 对照源码挂载和单文件命令的目录、别名、文件与管道输入 |
| [`node tests/distribution/declarations.integration.ts`](../../tests/distribution/declarations.integration.ts) | 安装后离线调用，核对声明和回调校验 |
| [`node tests/distribution/cli-plugin.integration.ts`](../../tests/distribution/cli-plugin.integration.ts) | 调用组合中的 CLI 动作 |
| [`node tests/distribution/build-composition.integration.ts`](../../tests/distribution/build-composition.integration.ts) | 核对[固定组合](../../plugins/build/docs/composition.md)的回调、转导、依赖裁剪和交付 |
| [`node tests/distribution/artifact-build.integration.ts`](../../tests/distribution/artifact-build.integration.ts) | 按入口构建，验证精简版不携带刷新实现、同源引用冲突和发布内容。制包场景还需 pnpm 11.9.0 和 tar |
| [`node tests/distribution/fixed-admission.integration.ts`](../../tests/distribution/fixed-admission.integration.ts) | 核对准入、嵌套及超限时业务未执行。可追加 CLI 文件路径 |

## 从安装到查询

先按现象选择常规测试。Windows 上涉及路径别名、依赖链接或重定向的场景需要能在临时目录创建目录联接。

- **选版和安装**：[版本](../../tests/projects/versions.test.ts) · [选源与更新](../../tests/installation/sources.test.ts) · [项目锁、缺件恢复与独立链接](../../tests/installation/install.test.ts) · [制品复用](../../tests/installation/artifact-store.test.ts)
- **使用安装结果**：[组合管理动作、查询与失败中止](../../tests/installation/management-actions.test.ts) · [临时 shell 配置与路径设置](../../tests/installation/setup.test.ts) · [直接包依赖与默认动作](../../tests/installation/package-project.test.ts)
- **目录安装**：[打包](../../tests/distribution/delivery-bundle.test.ts) · [发行依赖搬移](../../tests/distribution/delivery-releases.test.ts) · [归档还原](../../tests/installation/delivery-archive.test.ts) · [现场配置](../../tests/installation/delivery-site.test.ts) · [升级和回滚](../../tests/installation/managed-delivery.test.ts)

### 核对全局发行别名换源

同源 `update` 换版时，复跑[全局短命令](#核对全局短命令)，核对可执行的直链与锁定版本一致。
全局声明已指定来源时，`use` 应拒绝冲突的来源。要换源，复跑 [`switch-source`](../../plugins/install/docs/releases.md#更换发行源)：

- **源码**：[`node --test tests/installation/source-switch.test.ts`](../../tests/installation/source-switch.test.ts)。预览不执行项目代码；确认换源、切回后，新进程运行 `stamp` 应分别命中 B、A。
  注入撤链、写声明或锁、建链故障，核对原件和权限。遇并发替换应保留外来文件，按未恢复路径[核对换源记录](../../plugins/install/docs/dependencies.md#核对换源记录)。
- **安装版**：[`node tests/distribution/tool-actions.integration.ts dist`](../../tests/distribution/tool-actions.integration.ts)（[独占的完整构建目录](../development/build.md#独立构建-just-run) `dist`、Bun、pnpm 11.9.0、tar）。
  同版异源时，`$manage.switchSource` 预览，CLI 确认，`$manage.deps` 应指向新源和候选目录。
- **离线包试装后**：[`node tests/distribution/source-switch.integration.ts "<安装版 just-run.min.mjs>"`](../../tests/distribution/source-switch.integration.ts)。
  B 缺入口清单时保留 A；同版同内容的 A → B → A 中，`jr-magpie`、`system-one` 两次改指，`object` 始终不建直链。
- **[受管部署](#复跑受管入口集成测试)**：换源、切回后，`global-jr deps just-run` 的来源和版本应分别对应 0.3.0、0.4.0。
  两次 `default.json` 原文都不变，`global-jr check` 的 `jr` 和 `entry` 都应对应初始 0.4.0 宿主。

### 核对受管入口

先[隔离现场](strategy.md#隔离与证据)。从仓库根运行选版、安装核验和[预览发布测试](../../tests/installation/managed-plan.test.ts)：

```bash
node --test tests/installation/host-selection.test.ts tests/installation/host-verification.test.ts tests/installation/managed-plan.test.ts
```

- **预览与确认**：预览和确认无变化的请求都不取写锁、不创建 Home。有变化时，占用部署锁再确认，发布应失败且默认引用不变。替换预览用的项目文件、编辑 Home 链接或更新集合后，旧凭据应失效。
- **Home 只读**：在临时 Home 放入声明、锁、未知链接和实例配置。分别在预览、切换和回退后比对目录成员、文件身份、权限、修改时间和内容，均应保持原样。
- **[首装中断](../../plugins/launcher/docs/managed.md#中断和重备)**：只留下含 `id` 和 `revision` 的初始引用，缺少集合。换目标或重放原确认都应失败。同目标重新预览并确认 `add --initial` 后，只补集合，默认引用原文不变。

#### 复跑受管入口集成测试

用可信 PATH，备齐系统 tar、Node.js 24.18+ 和 pnpm 11.9.0。
按[离线复验普通包](../development/build.md#离线复验普通包)导出 `pnpm_config_store_dir` 和 `pnpm_config_cache_dir`，使用独占可写副本。将以下变量设为绝对路径：

- `deploy`：[空白部署](../development/build.md#部署受管入口)，须有 `node_modules`，没有 `hosts`、`catalog.json` 或 `default.json`。[脚本](../../tests/distribution/managed-host.integration.ts)在独占临时目录中使用副本。
- `packages`：存放五份[普通包](../development/build.md#将-jr-作为普通-node-项目制包)，按 `just-run-<版本>.tgz` 命名。用同一份待验源码指定下表的五个测试版号。脚本会执行它们，事先核实来源。

```bash
node tests/distribution/managed-host.integration.ts "$deploy" "$packages"
```

脚本应正常退出并报告通过。按下表定位差异，另用独占部署按[受管入口指南](../../plugins/launcher/docs/managed.md)复核：

| 调用方 | 加入、切换和回退时的预期 |
| --- | --- |
| A、B（共享锁） | 分别保持 0.2.0、0.3.0。只破坏 A 的原包摘要时，A 的解释和执行都应失败，项目命令和假 bin 都不能启动 |
| C（只有范围） | 试用、预览时仍用 0.2.7，确认加入才改选 0.2.8。只更新 `catalog.json`，回退默认版后仍用 0.2.8 |
| D（无直接要求）、受管全局入口、[跟随链接](../../plugins/install/docs/commands.md#让短命令跟随默认版) | 默认版依次为 0.4.0 → 0.3.0 → 0.4.0 |
| 固定链接 | 始终用 0.4.0。从 A、B 调用两类链接，均应命中[全局提供方](#核对全局短命令)，保留原 Home、工作目录和参数 |

手工复核时注意区分以下证据：

1. 移开作者目录，去掉 PATH 中的 pnpm，复跑 `jr-admin status` 和解释。直调普通包还应能脱离受管部署运行。
2. 从成员子目录对照 `jr --jr-explain` 与项目命令记录的 `process.argv[1]`、版本和提供方。用 `--jr-version` 换宿主，命令来源应不变。`global-jr check` 只核对全局入口。
3. [切换、回退](../../plugins/launcher/docs/managed.md#切换与回退默认版)各自只写 `default.json`。比对集合、部署入口、项目与 Home 的声明、锁和链接原文，均应不变。另有发行直链时核对它仍到原制品。
4. 回退后 `pointer.id` 恢复原值，`pointer.previous` 指向刚换下的安装，三次 `pointer.revision` 各不相同。重放切换确认应失败。

### 核对全局短命令

按[隔离要求](strategy.md#隔离与证据)准备用户目录和 `JR_HOME`。从仓库根运行 [`node --test tests/installation/global-link-ownership.test.ts`](../../tests/installation/global-link-ownership.test.ts)，对照[管理动作](../../tests/installation/management-actions.test.ts)和[发行源迁址](../../tests/installation/sources.test.ts)：

- **写入目标**：Node 分别传清单路径和 `{ consumerManifest }`，管理动作传 `in`。显式项目写入指向全局目录或别名时，在构建、pnpm 和写入前拒绝。Node 同目录改用异名清单也不能改动全局锁。CLI 的 `--in` 另用[环境专项](#安装和交付专项)中的 `environment.integration.ts` 核对。
- **目录身份**：用例模拟 `stat` 结果，未做真实挂载。`realpath` 不同，但最近已有祖先的 `dev`、`ino` 和剩余路径都相同，仍须拒绝；设备不同或待建路径分别为 `home` 和 `app/home` 时允许独立接入。
- **缺少原绑定**：完整源码链接执行和撤销均失败。接入同别名、同命令的另一来源须在保存前失败，声明、锁和链接不变。无关接入可继续；恢复原来源后原文件能再次输出 `ok global stamp`。只留标记、正文已改的文件不阻止接入，也不能被认领。
- **撤销**：工具失效但归属可证时，`unlink` 只撤链接；全局 `remove` 还清理目标绑定和对应锁项。撤销前换入字节和权限相同的另一文件，须保留替换件。
- **回滚**：模拟新链接写到一半失败，核对无占位、可重试，换版时恢复旧链接和锁。撤销后保存失败，逐字节比对原声明、锁和链接。清理或恢复前被其他文件占位时，保留替换件并报告未恢复项。

按[普通包离线复验](../development/build.md#离线复验普通包)核对分派。测试用同一安装和两个独立的 `JR_HOME`，都以 `ink` 绑定提供 `stamp` 的源码工具：

1. 在有本地 `exec` 的项目中用 `jr exec --from ink -- stamp` 证明它能成功并写入标记，再清除标记。
2. 在项目外分别用 `jr link stamp` 和 `global-jr link stamp` 建链，每个入口用一个 Home。
3. 在项目外、缺 `exec` 的项目、有同名 `exec` 的项目中直接运行各自返回的 `file`，均须退出 0、输出 `ok global stamp`，且本地标记不得重现。

### 安装和交付专项

涉及包管理时用[离线 pnpm 11.9.0](../../plugins/install/docs/dependencies.md#pnpm-与工作区)、本地包和隔离存储。Windows 上确认 JR 能找到 `pnpm.exe` 或 PATH 目录下的 `node_modules/pnpm/bin/pnpm.mjs`。

目录安装演练的 `dist` 代表[完整 JR 构建目录](../development/build.md#独立构建-just-run)。另需空闲回环端口，把 `pnpm_config_store_dir` 指向含 `yaml@2.8.2` 的预热存储副本。打包端和接收端分开验收。

| 命令 | 工具 | 观察点 |
| --- | --- | --- |
| [`node tests/installation/environment.integration.ts`](../../tests/installation/environment.integration.ts) | Bun、pnpm | 对照源码、安装版和显式项目选择；共用单文件从项目外用 `jr` 建链，在缺 `exec` 的项目内运行 |
| [`node tests/installation/install-author.integration.ts`](../../tests/installation/install-author.integration.ts) | Bun | 从作者目录构建、升级、同版保护与离线恢复 |
| [`node tests/installation/pnpm.integration.ts`](../../tests/installation/pnpm.integration.ts) | pnpm | 写入范围、冻结恢复与失败回滚 |
| [`node --test tests/installation/bundled-packages.integration.ts`](../../tests/installation/bundled-packages.integration.ts) | Bun、pnpm、tar | 随版普通包的本地来源、既有覆盖、双版本和冻结恢复 |
| [`node tests/distribution/project-delivery.integration.ts dist`](../../tests/distribution/project-delivery.integration.ts) | 完整构建、Bun、pnpm | 同机两处隔离安装，空 PATH 下启动、授权查词、撤销覆盖和文件损坏；升级后对照直接调用与已接入的旧绑定 |
| [`node tests/distribution/ignored-optional-delivery.integration.ts`](../../tests/distribution/ignored-optional-delivery.integration.ts) | pnpm、tar | 用合成本地包验[可选依赖](../../plugins/delivery/docs/directory.md#准备生产依赖)的保留与省略，无需完整 JR 构建。验证显式选择与锁冲突时无输出、原锁不变 |
| [`node tests/installation/manage-tools.integration.ts`](../../tests/installation/manage-tools.integration.ts) | pnpm | 用源码 JR 为源码和包工具建链。切换调用者的 `JR_HOME`，在 PATH 前放同名 JR，核对原提供方、工作目录、空格参数、`--`、帮助名、换版与撤销 |
| [`node tests/distribution/plugin-package.integration.ts`](../../tests/distribution/plugin-package.integration.ts) | pnpm、Bun、tar | 交付后再挂载、构建边界与缺件诊断 |
| [`node tests/distribution/optional-plugin.integration.ts`](../../tests/distribution/optional-plugin.integration.ts) | pnpm、Bun、tar | 两个项目用同一份包，分别安装和省略刷新依赖并生成各自的锁；核对改挂、预览、设置和实际调用次数，排除消费方同名包干扰 |
| [`node tests/distribution/package-policy.integration.ts`](../../tests/distribution/package-policy.integration.ts) | pnpm、Bun、tar | 对照插件包中内嵌库与消费项目安装的外置库，核对实际取值和依赖声明 |
| [`node tests/distribution/descriptions.integration.ts`](../../tests/distribution/descriptions.integration.ts) | pnpm、Bun、tar | 对照源码、包、移位的独立命令和安装版，核对选版、示例资源、旧制品诊断与挂载 |

JR 自身的两轮构建、资源和全新安装见[构建与首装演练](../development/build.md)。
