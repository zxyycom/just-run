# 验证入口声明、调用与安装

[文档导航](../document-navigation.md) · [复跑入口](strategy.md#维护与复跑) · [隔离与证据](strategy.md#隔离与证据)

从 JR 根目录运行。常规测试可按[领域补验](strategy.md#选择检查)，也可单独运行，例如 `node --test tests/projects/command-tree.test.ts`。要核对打包、安装或真实工具的行为，再选对应的专项命令。

## 从清单到调用

| 要查什么 | 常规测试 |
| --- | --- |
| 找到了哪个依赖或入口？ | [最近清单、作用域和冲突](../../tests/projects/project.test.ts) · [跨项目挂载](../../tests/projects/mounts.test.ts) · [依赖与公开入口查询](../../tests/installation/discovery.test.ts) |
| 只在本项目使用依赖时如何点名？ | [本地与全局、临时选版、帮助和参数转交](../../tests/projects/dependency-command.test.ts) · [书目工具的三层对照](../../examples/README.md#书目工具直接调用) |
| 只选一种调用方式要装什么？ | [独立命令和同一函数的两种校验](../../tests/projects/independent-command.test.ts) · [只查动作和按需执行](../../tests/projects/actions-independent.test.ts) · [只按地址连接](../../tests/service/remote-client.test.ts) |
| 查声明要加载什么？ | [声明查询与执行隔离](../../tests/projects/declarations-boundary.test.ts) · [本地清单引用和业务数据的区别](../../tests/projects/declaration-references.test.ts) · [旧制品分别恢复公开入口、原声明和绑定来源](../../tests/projects/descriptions.test.ts) |
| 分派作者请求时检查哪些声明？ | [按名分派只展开选中的作者命令，内置构建和发布仍检查完整清单；目录与调用槽位分别检查旧键冲突](../../tests/distribution/author.test.ts) |
| 回调依赖未安装时还能用哪些入口？ | [声明方选源、改挂、预览和实际取用](../../tests/projects/optional-package.test.ts) |
| 命令收到哪些参数？ | [声明诊断、帮助、分派与转发](../../tests/projects/command-tree.test.ts) |
| 文件和附件来自哪里？ | [同名文件、`baseDir`、stdin 冲突、1 MiB 边界与取消清理](../../tests/execution/inputs-invocation.test.ts) · [摘要去重、损坏补件与中断清理](../../tests/execution/inputs.test.ts) |
| 声明和回调在哪一步校验？ | [跨文件声明](../../tests/projects/manifest-dsl.test.ts) · [原生 `$ref`、槽位与回调](../../tests/execution/schema-inputs.test.ts) · [声明生成和双方校验](../../tests/distribution/declarations.test.ts) |
| 请求怎样展开和执行？ | [不加载执行层读取文档](../../tests/execution/document.test.ts) · [合并规则和输入来源](../../tests/execution/requests.test.ts) · [预览、只读限制和恢复后的实际调用](../../tests/execution/local.test.ts) · [组合运行](../../tests/projects/composition.test.ts) |

定向加载和重复调用见[程序接口](runtime.md#项目与常驻应用)，进程内等待、取消和共池见[资源调度](scheduling.md#选择准入场景)。

### 核对插件设置

运行 `node --test tests/projects/settings-*.test.ts tests/distribution/settings.test.ts`，分开核对：

- **来源与冲突**：根项目和只导出动作的直接依赖也能查到；同一声明的多个挂载只列一次。按稳定 ID 和挂载名分别点查。不同来源共用 ID 时，按别名写入也应失败且不创建配置。
- **声明与解析**：单层合法但合并结果缺必填项时，完整检查应失败。凭据只接受引用，拒绝明文且不回显输入。查询不运行插件、不取凭据，也不打开无关 Schema。
- **内联取值**：[命令预检](../../tests/projects/settings-cli.test.ts)在没有全局绑定时也能列出用户层整数的待取请求；同一写法在目录层应被拒绝。[允许对象的字段](../../tests/projects/settings-files.test.ts)仍按数据校验，不执行其中的动作。
- **按需生成**：[文件请求](../../tests/projects/settings-requests.test.ts)对照待取、有效、无效三种结果和模块加载记录。[按需读取](../../tests/projects/settings-demand.test.ts)核对调用次数、最终值和来源：内联质量优先，同层文件仍可补齐格式。另验对象合并和关联字段校验。
- **执行环境**：[隔离源码入口](../../tests/projects/settings-boundary.test.ts)后，声明校验和分层取值可独立完成。主入口需要动作却缺执行端时应报错；组合内部命中部署动作时也须拒绝，工作目录的同名动作不能接管。
- **并发与复用**：暂停第一次计算，第二次应能独立返回。同一设置实例再读时，`first` 复用同一版本最先成功的值，`each` 重新执行。改写请求后，旧计算仍返回给原调用方。
- **授权与执行**：[提供方](../../tests/projects/settings-providers.test.ts)和[默认回调](../../tests/projects/settings-callbacks.test.ts)分别核对未授权时零调用、取消和诊断脱敏。回调还要区分目标加载、实参校验、动作执行和结果校验。

#### 验证随版设置包

准备 Bun，运行 [`node --test tests/integrations/settings-package.test.ts`](../../tests/integrations/settings-package.test.ts)：

1. 从隔离目录导入 `@just-run/settings`、`/layers` 和 `/schema`，检查版本、依赖和 TypeScript 声明。让同一制品的两份独立副本交替运行设置请求，第 65 层应在进入动作前被拒绝。
2. 从包构建独立命令，移开作者目录后，与 Node 直接读取的结果对照：用户层质量为 `67`，文件请求返回格式 `webp`，内联动作返回宽度 `64`。

#### 在完整发行版中复验

复验完整制品时，用隔离的用户目录、`JR_HOME` 和工作目录，在源码目录外按[示例](../../plugins/settings/docs/development.md#声明插件设置)创建合成插件：

1. 用随版 JR [初始化用户层](../../plugins/settings/README.md#从模板开始)。本地 Schema 应与同层 `schema` 输出等价，质量仍为默认值 80。
   另在支持 YAML Schema 的编辑器中断网打开 YAML，核对质量说明、90 合法、101 越界。直接校验 JSON Schema 不能证明编辑器给出了提示。
2. 用户层设 90，当前目录设 75。用随版 [Node 入口](../../plugins/settings/docs/development.md#从-node-调用)与 CLI 的 `explain` 对照，应同为 75、来源 `directory`。
3. 在[第二个项目改挂命令](../../plugins/settings/docs/development.md#在另一个项目改挂命令)，应读到 90、来源 `user`。再按[插件包验收](../../plugins/build/docs/package.md#打包与验收)改用包依赖，移走临时作者目录后，核对标识、版本、值和来源不变。
4. 用 [`--shared`](../../plugins/settings/README.md#共用一个值) 为用户层设置 Python，再为 `picture` 单独覆盖。共用 Schema 不含 `quality`。

   CLI 和独立 Node 应先读到 `user`，执行 `global-jr settings unset picture python --scope user --in .` 后恢复 `shared:user`。

### 核对公开声明和示例

运行 [`node tests/projects/capabilities.integration.ts`](../../tests/projects/capabilities.integration.ts) 检查主线公开声明及示例形状，不执行示例。要同时检查[按需准备的插件](../development/setup.md#维护独立插件)，追加 `--plugin <目录名>`，可重复。[mdpeek](integrations.md#原生命令对照)依赖外部制品，由安装后的专项验证检查。

要执行示例，另起一次命令，在脚本名后选择以下参数：

- `count transform`：核对预览、示例错误位置和回调替换。
- `package`：先用源码核对直接依赖调用和下游挂载，再打包并移开作者目录，用插件包复验并检查独立命令。需 pnpm 11.9.0、Bun 和 tar。

### 对照源码与制品

以下专项都需要 Bun。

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

以下涉及包管理的专项用[离线 pnpm 11.9.0](../../plugins/install/docs/dependencies.md#pnpm-与工作区)、本地包和隔离存储。Windows 上确认 JR 能找到 `pnpm.exe` 或 PATH 目录下的 `node_modules/pnpm/bin/pnpm.mjs`。

| 命令 | 工具 | 观察点 |
| --- | --- | --- |
| [`node tests/installation/environment.integration.ts`](../../tests/installation/environment.integration.ts) | Bun、pnpm | 对照源码、安装版和显式项目选择 |
| [`node tests/installation/install-author.integration.ts`](../../tests/installation/install-author.integration.ts) | Bun | 从作者目录构建、升级、同版保护与离线恢复 |
| [`node tests/installation/pnpm.integration.ts`](../../tests/installation/pnpm.integration.ts) | pnpm | 写入范围、冻结恢复与失败回滚 |
| [`node --test tests/installation/bundled-packages.integration.ts`](../../tests/installation/bundled-packages.integration.ts) | Bun、pnpm、tar | 随版普通包的本地来源、既有覆盖、双版本和冻结恢复 |
| [`node tests/distribution/project-delivery.integration.ts dist`](../../tests/distribution/project-delivery.integration.ts) | 完整构建、Bun、pnpm，缓存有 `yaml@2.8.2` | 同机两处隔离安装，空 PATH 下启动、授权查词、撤销覆盖和文件损坏；升级后对照直接调用与已接入的旧绑定 |
| [`node tests/distribution/ignored-optional-delivery.integration.ts`](../../tests/distribution/ignored-optional-delivery.integration.ts) | pnpm、tar | 解包核对实际保留及省略的依赖，验证显式选择与锁冲突时无输出、原锁不变 |
| [`node tests/installation/manage-tools.integration.ts`](../../tests/installation/manage-tools.integration.ts) | pnpm | 源码联调与短命令 |
| [`node tests/distribution/plugin-package.integration.ts`](../../tests/distribution/plugin-package.integration.ts) | pnpm、Bun、tar | 交付后再挂载、构建边界与缺件诊断 |
| [`node tests/distribution/optional-plugin.integration.ts`](../../tests/distribution/optional-plugin.integration.ts) | pnpm、Bun、tar | 两个项目用同一份包，分别安装和省略刷新依赖并生成各自的锁；核对改挂、预览、设置和实际调用次数，排除消费方同名包干扰 |
| [`node tests/distribution/package-policy.integration.ts`](../../tests/distribution/package-policy.integration.ts) | pnpm、Bun、tar | 对照插件包中内嵌库与消费项目安装的外置库，核对实际取值和依赖声明 |
| [`node tests/distribution/descriptions.integration.ts`](../../tests/distribution/descriptions.integration.ts) | pnpm、Bun、tar | 对照源码、包、移位的独立命令和安装版，核对选版、示例资源、旧制品诊断与挂载 |

JR 自身的两轮构建、资源和全新安装见[构建与首装演练](../development/build.md)。
