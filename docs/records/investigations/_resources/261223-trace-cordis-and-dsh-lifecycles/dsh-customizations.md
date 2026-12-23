# DSH 的 Cordis 定制与配置实验

[选型报告](../../261223-trace-cordis-and-dsh-lifecycles.md)的依据，限定于 DeepSeek Harness（DSH）`dsh-v0.3.0-rc.4`。核心、Loader 和 Include 的观察来自独立实验；启动、设置和热更新策略按该标签的源码与文档核对。完整 [CLI](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/apps/cli/package.json) 要求 Node.js `^24.22.3 || >=26.13.1`，本次使用 Node.js 26.8.2，只运行了独立包。

## 哪些能力来自哪一层

- **Cordis 核心**：[插件挂载、服务注入、事件和清理](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/docs/cordis-primer.md)。一个服务由哪个插件提供、哪些消费者要等它，由运行时维护。
- **Loader 与 Include**：Loader 管配置条目的创建、禁用和更新；Include 读取配置文件、应用补丁并协调写回。DSH 的 [`--dump-config`](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/boot/app-boot/README.md#previewing-the-effective-configuration) 复用补丁算法，能标出来源，表达式仍待求值。
- **DSH 宿主**：profile 选择 bundle，按顺序叠加 profile、用户目录和命令行补丁。补丁按条目 ID 寻址，覆盖 `config` 时整项替换。[基础 bundle](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/bundle/base/cordis.patch.yml) 的行序不规定启动次序。
- **业务插件**：[AgentLoop](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/core/agent-loop/src/index.ts#L180-L221) 声明七项依赖，就绪后向 [AgentRegistry](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/core/agent/src/index.ts#L412-L448) 登记创建工厂。[工具插件](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/extensions/tool-cordis/src/index.ts#L12-L26)依赖 `tools` 和 `cordisInspect`，由[工具注册表](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/core/tools/src/index.ts#L169-L197)登记撤销逻辑。只装核心包不会得到这些服务。

## 补丁归属

[DSH 的 vendor 清单](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/vendor/README.md#local-modifications)涵盖 12 个包，列出 8 组构建适配、4 组上游回移、18 组本地补丁。编号按原清单保留，独立维护的 IM 包另计。

| 编号 | 改动所在层 | 改动要点 |
| --- | --- | --- |
| B1–B8 | 构建与发布 | 独立命名和版本、TypeScript 构建、模块导出、发布源文件、翻译资源 |
| U1–U4 | 上游回移 | 跨树迁移与 ID 冲突检查、YAML 别名定位、延迟创建错误栈、事件撤销与错误隔离 |
| P1、P3 | 资源与文档 | 移除需特殊加载器的 HMR 翻译导入，补足 API 注释 |
| P2、P10 | 核心与 Loader | 清理和初始化交错时保留所有权；切换作用域与配置时刷新依赖；禁用时等待卸载 |
| P5–P8 | 配置 | 预览与加载共用解析器；暴露未保存结果；区分输入和生效值；支持部分字段原地更新 |
| P4、P9、P11–P13 | 加载与热更新 | 监听就绪和路径规范化、保存原始模块身份、兼容含冒号的旧 ID、Web 导入和目录缓存键 |
| P14–P18 | HTTP 与文件 | 处理 Node 与 undici 的表单和请求头差异，合并取消信号，单独选用 rc.13 的 HTTP 源码，允许中止文件类型探测 |

选包要考虑版本配套。DSH 核心基于上游 rc.12，自行发布为 4.2.1；[上游 rc.16 的 Include](https://github.com/cordiverse/cordis/blob/9aba57ae1d6d648926535838a08f19ab2a0e3cd7/packages/include/src/index.ts#L1-L15) 已使用 `@cordisjs/spec` 和 `@cordisjs/group`。本次未验证把 DSH 的配置栈与上游 rc.16 混装。

## 配置更新实测

2026-12-23，Linux x86-64、Node.js 26.8.2。临时项目用 `pnpm install --ignore-scripts` 安装 `@deepseek-ai` 同一作用域的 `cordis` 4.2.1、`cordis-plugin-loader` 和 `cordis-plugin-include` 各 1.2.1、`schemastery` 3.20.1、`cosmokit` 1.10.1。

### 换组与禁用

同时把消费者的隔离标签和配置从 A 改到 B。实际顺序为 `启动 A/A → 停完 A → 启动 B/B`，没有观察到用 B 的配置读取 A 组服务。禁用 B 时暂停清理，[`entry.update`](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/vendor/loader/src/config/entry.ts#L118-L171) 等到清理结束才完成。

### 哪些字段能原地更新

[AgentLoop 的并发上限](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/core/agent-loop/README.md#use-this-package)标记为 `.volatile()`，从下一批工具调用起读取新值。Schemastery 标记字段，Cosmokit 提供引用，Core 保存生效配置，[Loader](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/vendor/loader/src/config/entry.ts#L138-L211)判断更新方式。只有实例处于运行中、上下文不变、仅改配置且普通字段的原始和解析后取值满足比较条件时，才会原地提交所有引用并通知当前实例。

合成插件把周期和标签设为可在线更新，周期最小值为 1，设备是普通字段。实验直接调用 `Entry.update`，没有经过设置编辑器。

| 操作 | 观察 |
| --- | --- |
| 周期 5 → 10，标签 v1 → v2 | 实例和配置对象不换；一次通知同时读到 10 和 v2 |
| 同时把设备 A 换成 B，周期改为 11 | 先停 A 再启动 B，配置对象换新 |
| 把周期改为 0 | 仍为 `ACTIVE`，无变更通知；`rawConfig` 为 0，生效引用仍为 11 |
| 撤下再提供依赖 | 先 `PENDING`，再以 0 校验失败，进入 `FAILED`；`effectiveConfig` 仍可读到 11 |
| 显式改为 12 | 用新提供方成功启动，恢复 `ACTIVE` |

[P7 的配置访问器](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/vendor/cordis/src/fiber.ts#L671-L703)分别表示原始输入、候选解析和上次生效值。确认实例当前是否可用还要核对运行状态。复核时可从 [DSH 更新用例](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/scripts/loader-volatile-update.spec.ts)出发，在无效输入后加一次依赖撤换。

### 运行中生效与文件写回

以 [Include 的临时 JSON 文件用例](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/scripts/cordis-include-journal.spec.ts)为基础，检验写入失败和并发编辑。

| 操作 | 观察 |
| --- | --- |
| 移开文件，运行时将 a 从 1 改成 2 | 实例读到 2，`flush()` 报一项未保存 |
| 原样放回文件，先 `refresh()` 再显式重试 `flush()` | 刷新仍报告未保存，重试后文件变为 2 |
| 外部改 b，运行时改 a | 两项都保留 |
| 同时改 a，文件写 5、运行时写 6 | 最终文件和实例都是 5 |

[上游 rc.12](https://github.com/cordiverse/cordis/blob/01b396240ce47cf2779c40af9bc445bb748fe112/packages/include/src/index.ts#L241-L265)已有变更日志和合并逻辑。[P6](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/vendor/include/src/index.ts#L316-L407)增加待写重试、未保存错误上报和停止时清理子树。队列清空不代表本方值赢得了冲突。

## 宿主如何处理失败

以下是 DSH 各入口的策略，不能从上述底层实验直接推断。

- **启动**：[app-boot](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/boot/app-boot/README.md#startup-and-reload-failures)等待装配结束，再审计必需条目。必需项未激活会清理并拒绝启动，可选项允许带告警继续。
- **配置重载**：[`dsh-hmr`](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/boot/hmr/README.md#understand-the-implementation) 与 vendor 中的 HMR 是两个包。基础配置 `root: []` 只设置显式配置监听。[重新装配](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/boot/app-boot/src/index.ts#L385-L437)区分旧故障、新增故障和明确要求启用的目标；失败时成功的同级插件可以继续运行。
- **设置编辑**：[Settings](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/settings/settings/src/index.ts#L388-L426)限制可写路径，传入预期修订时拒绝过期写入。[Config Editor](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/boot/config-editor/src/index.ts#L218-L263)对活实例先校验完整候选，再[检查覆盖、原子替换并核对激活](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/boot/config-editor/src/index.ts#L323-L360)。失败时尝试恢复旧文件并重装旧配置，恢复本身也可能失败。
- **安装与启停**：[Plugin Manager](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/boot/plugin-manager/README.md#known-limitations-and-deferred-work)分开记录安装、选用、已生效和需重启。配置写入与自动重载经 [`runExclusive`](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/boot/hmr/src/index.ts#L264-L282) 排队，包管理命令不全在该队列内。
- **代码替换**：[普通模块替换](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/boot/hmr/src/index.ts#L590-L738)失败时有恢复旧实现的路径；[重组整个 profile](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/boot/hmr/README.md#L63-L77)时，若旧模块已从缓存移除且新实现加载失败，旧代码可能已停止。
