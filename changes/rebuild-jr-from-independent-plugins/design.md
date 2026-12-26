# Design

判断一条依赖是否必要，先问：**去掉它，哪个入口的哪个结果会改变？** 由需要这个结果的一方持有依赖。

## Context

[依赖调查](../../docs/records/investigations/261225-review-project-boundaries.md)同时找到了业务调用、示例联调和开发测量中的引用。
目录位置能提示哪里需要复查，实际调用决定依赖归属。以现有能力为对照，在独立工作区重新建立依赖关系。

本稿关注插件如何组合。[独立检出](../establish-independent-jr-workspace/proposal.md)关注整仓维护，[编写和发现](../improve-plugin-authoring-and-discovery/proposal.md)关注作者如何描述入口、使用者如何找到它。

## Goals / Non-Goals

- **目标**：JR 和其他工具按[同样的规则](../../docs/records/decisions/261217-compose-just-run-as-a-project.md)组合普通插件。换一个调用方，仍能单独使用所需能力，也能重新组合出 JR。
- **范围**：保留全部能力，按新契约设计清单、请求、命令、动作与 Node 接口，不兼容旧接口。
- **边界**：主线切换、远端发布、真实安装升级和调度内核仓库变更需另行授权。

## Decisions

### Intended Change

#### 插件与组合

组合的单位是插件。“内部”描述一个插件在某次组合中的用途，“项目”只指共同维护一组约定的范围。
外层可以集中声明内部插件和公开入口，内部插件也能在别处使用。[普通函数](../../docs/records/decisions/261217-bind-functions-as-actions.md)可以直接参与组合。需要单独维护一组声明时再设清单。

**绑定**是给实现取一个供当前组合使用的名字。**公开**决定别人通过提供方能发现哪些入口。
按[现行规则](../../docs/projects/create.md#路径与可见性)，省略 `exports` 与空导出一致，[只公开显式导出的入口](../../docs/records/decisions/261226-expose-only-declared-entries.md)。
当前组合可以按直接依赖别名查询和调用提供方的公开命令与动作，下一层不会自动取得同样的绑定。

公开范围与访问权限分开。使用者可以自行绑定有权访问的模块或直接用 Node 导入，所用源码路径变化由使用者跟进。

#### 依赖选择

Runtime、CLI、Settings 和 DSL 都是普通插件。按每条调用路径判断前提，区分以下几种关系：

| 需要的结果 | 依赖归属 |
| --- | --- |
| 复用固定算法 | 使用该算法的插件直接导入公开模块 |
| 传入已经算好的值 | 调用方取得值，按参数契约传入 |
| 运行时才有实参，允许更换实现 | 消费方约定回调的输入输出，组合方选择实现 |
| 组织多个能力完成任务 | 组织流程的入口选择调用方式；通过 JR 执行动作时由该入口接入 Runtime |
| 仅类型、构建或测试阶段需要 | 使用它的包按实际阶段声明 |

按[清单取值约定](../../docs/records/decisions/261225-locate-plugin-inputs-by-convention.md)，JR 维护者约定 `jr.yaml` 的字段位置和用途，组合方选择来源，消费插件解释并校验自己的输入。
直接传值、固定默认值和读取批次文件都可以独立完成。需要[用户偏好](../../docs/records/decisions/261224-unify-plugin-settings.md)的入口接入 Settings。

### Resulting Impacts

#### 能力与交付

按使用方的任务盘点能力，记录最小操作、输入输出、失败条件、必要前提、维护方和新调用方式。
覆盖默认组合之外的插件。示例、测量、测试和脚本也要能指出服务对象。

供人单独选用的插件用 README 说明用途、前提、最小调用和预期结果。内部插件可由外层说明，同一清单的多个入口可共用说明。

同一实现可提供 [JR 和 Node 入口](../../docs/records/decisions/261225-colocate-jr-and-node-entries.md)，按[交付目标](../../docs/distribution/build.md)生成制品。
[开发标记](../../docs/records/decisions/261225-scope-dev-plugins-to-delivery.md)影响默认交付，`optional` 决定运行时能否缺席。

按[选定来源](../../docs/records/decisions/261224-install-from-sources-or-one-archive.md)的声明和适用的锁恢复安装，Node 依赖交给 [pnpm](../../docs/records/decisions/261218-delegate-node-dependencies-to-pnpm.md)。
调用某个入口不意味着源会单独提供它。

#### 推进顺序

[基线](resources/baseline.md)记录起始修订、隔离方法和旧版结果。先一次拆开待验插件，按实际缺项分批恢复。
前三阶段各有独立验收记录。默认组合与自举在本计划中实施，再对照基线验收整体结果。

| 主题 | 可单独验收的结果 |
| --- | --- |
| 声明与发现 | 普通展开和声明查询不依赖执行环境；当前组合能调用直接依赖，公开列表只含显式导出 |
| 插件组合与独立调用 | 直接导包、独立 CLI 和 JR 动作按各自前提运行；固定参数与用户偏好分开验证 |
| 构建与按源安装 | 对照源声明核对制品和依赖，在隔离目录复验安装、升级与调用 |
| JR 默认组合与自举 | 复现本地与托管执行、管理和构建等默认行为；首轮 JR 能再次构建自身 |

优先从插件的公开入口自举。首轮确有启动条件缺口时，才由最小引导脚本补齐并记录原因。两轮共用构建规则。

#### 声明与发现的交接

完成态：`e1dba6a`，计划 `separate-declaration-discovery`。从该提交的计划目录读取迁移与验证记录。

- **读取**：`@just-run/dsl` 展开清单，`@just-run/dsl/document` 解析文本。
  [声明查询](../../plugins/declarations/README.md)用 `@just-run/project/discovery` 列表和点查。坏签名不妨碍文档定位或按种类查动作。
- **使用**：[编辑器](../../docs/projects/create.md#本地项目)内直接用 `$book.count`。
  查动作用 `global-jr plugin info count --alias book --project .`；
  调命令用 `global-jr project run --project . book notes count "  Notes  "`。
- **公开**：第三方不能沿私有绑定继续查找。显式挂载后按新名调用，目标仍在声明处解析。
- **验证**：在无内核和执行实现的七包副本查到 `count`。独立的声明查询制品同样可用。源码和插件包三层调用、两轮 JR 构建普通笔记命令均通过。对照[原始基线](resources/baseline.md)，55 个项目共减少 90 项隐式入口，没有移除显式入口。

#### 插件组合与独立调用的交接

完成态：`7234159`，计划 `compose-plugin-entrypoints`。

- [笔记计数](../../plugins/cli/examples/command-tree/standalone.md)：直接导入、命令树调用、JR 动作都能将 `"  Notes  "` 计为 5。只有 JR 动作按 Schema 拒绝空文本。五包生产副本和从中构建的单文件都不需要 JR Runtime。
- [替换实现](../../examples/plugin-callbacks.md#复用上传器的分片函数)：两种回调分别得到 `NOTES` 和 `(Notes)`。上传均返回 `offline://fr/am/e`；自行绑定分片函数不改变提供方的公开列表。
- [参数来源](../../plugins/settings/README.md#共用一个值)：固定与批次直接传值，设置才合并多层偏好。改坏命令签名不影响[独立审阅](../../plugins/extensions/document-review/README.md#从项目清单取得阅读入口)。

- [源码依赖](../../docs/development/guide.md#单独消费源码入口)：普通设置预检、版本读取、服务端点与无调度附件不需要内核。随版 Settings 库仍提供动态请求执行。交付阶段再核对整包、选库、升级和源码专用测量的前提。

#### 构建与按源安装的交接

完成态：`98e9452`，计划 `verify-source-delivery`。验收区分制包和接收：

- [受管更新](../../docs/installation/releases.md)：按选定源和各版清单定位。相同路径写法不同不换锁；升级父项目时清空缓存，也不能同版替换锁定的子件。
- [单独的库](../../docs/distribution/package.md)：保留声明的资源和本地类型，不需要随包交付 JR 绑定。点查版本与资源沿用 DSL 语法，目标路径相同的声明按字节核对。
- [源码测量](../../docs/development/performance.md)：四组源码实跑，媒体组用替身。五组均拒绝缺少源码的独立交付。根构建仍排除开发绑定。
- 以本地候选、空 PATH 的应用目录和独立消费项目复验。System One 不带可选的 Magpie、Metrics 也能调用合成通道。开发示例的准备和生产安装分别检查。

#### 由普通项目组合 JR

- 用公开的 `@just-run/build/author` 从 Node 启动。默认构建和本地发行已满足需求，删除仅作转发的两条作者请求，保留 `release` 的版本联动、打包和摘要核对。有显式的作者请求时仍优先执行它。
- 清单以声明来源为准。可通过已支持的 JSON 指针取包的公开路径，例如 `./plugins/launcher/package.json#/exports/.`，相对路径仍从提供方定位。构建脚本也从提供方取得入口。
- 在临时副本内改变实现文件位置，保留提供方的公开导出。重命名根命令并给另一个消费项目挂载，核对环境选择、构建和服务不依赖旧位置或名称。
- System One 的 review 示例使用本地 Magpie 制品。仓库准备工作按源码工具链执行，插件生产依赖由使用方按包声明恢复。
- 首轮和第二轮构建 JR 自身都需要目标源码和作者依赖。另把两轮生成的普通笔记工具单独移出，才验证脱离源码运行。

#### 四类检查

每阶段均用[三层独立性](../../docs/records/decisions/261226-verify-independence-per-entry.md)核对所选入口，尽早试用真实制品，不以延迟导入替代交付验收。
按[测试策略](../../docs/testing/strategy.md)核对以下证据，具体对照见[验收场景](resources/composition-cases.md)。

| 检查 | 需要的证据 |
| --- | --- |
| 自描述 | 从公开声明找到入口与说明，按最小示例得到预期结果 |
| 静态依赖 | 分阶段核对声明、实际导入、公开导出和资源引用；动态目标留给实际调用验证 |
| 隔离消费 | 仓库外只按声明准备环境；缺少必需项时能定位原因，缺少可选项时基础路径仍成功 |
| 交付 | 移走作者源码和发行源，用实际制品复跑承诺的操作，核对随附类型、说明、资源及运行文件 |

## Risks / Trade-offs

- 全量隔离可能使同一缺项引起多处失败。按最小操作和缺失的提供方归类，先恢复共同前提。
- 本地链接可能仍指向原仓库。核对解析后的真实路径，试验使用独立目录与状态副本，便于回退。
- 接口变化会使旧命令失效。用相同的业务输入、结果及失败条件对照新旧用法，保留原实现供复核。
- 安装切换遵守[受管文件边界](../../docs/records/decisions/261224-upgrade-managed-installations-in-place.md)。[原单](../../docs/records/decisions/261216-freeze-hosted-bindings-per-submission.md)沿用提交时的绑定，不用新实现重投。状态不兼容时保留旧件，由原版排空，新版另建状态目录。

## Open Questions

无待决的产品问题。[总验收](resources/verification.md)记录独立检出、第二轮制品、扩展与现场边界。长期依据见[入口独立性调查](../../docs/records/investigations/261226-verify-plugin-independence.md)和[按入口判断的决策](../../docs/records/decisions/261226-verify-independence-per-entry.md)。
