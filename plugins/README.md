# 按用途查找工具

[`jr --help` 看命令](launcher/README.md#确认用的是哪一份-jr)，[`deps` 查依赖、`show` 查公开入口](manager/docs/query.md)。

在核心插件目录用 `global-jr inspect --in .` 看用途。只有 Node 模块时，`global-jr show --in .` 返回 `[]`，按 README 和 `package.json` 的 `exports` 导入。

- **使用已有工具**：[接入和配置工具](#接入和配置工具) · [组合随版工具动作](#组合随版工具动作) · [可选项目](#可选项目)
- **编写、运行和分发**：[编写命令和请求](#编写命令和请求) · [在本地执行](#在本地执行) · [连接和管理服务](#连接和管理服务) · [构建和交付](#构建和交付)

清单语法和默认全局命令无需另装插件。安装版标有“联网”的链接指向同版源码，离线使用看“用 JR”一栏。

## 编写命令和请求

| 想做什么 | 用 JR | 单独复用 |
| --- | --- | --- |
| 给函数加命令 | [写签名和选项](cli/README.md#签名与选项) · [生成帮助和示例](cli/README.md#给命令写帮助和示例) | [CLI](cli/README.md) 按命令树解析参数，直接调用函数 |
| 让请求能调用函数 | [绑定动作](actions/docs/binding.md#模块与声明)，在组合中用 [`$input`](actions/docs/binding.md#项目入口) 取调用方输入 | [Actions](actions/README.md) 读取本地动作声明或调用 JS/TS 模块 |
| 复用外部程序的 JSON 输出 | 用 [`native` 绑定本地程序](actions/docs/binding.md#原生命令) | [Native Process](native-process/README.md) 把程序绑定为动作 |
| 组合多次调用 | 写 [YAML 或 JSON 请求](dsl/docs/requests.md)，按需[复用清单声明](../docs/composition/manifest.md#复用声明)或[合并请求片段](dsl/docs/requests.md#引用与合并) | [DSL](dsl/README.md) 解析文本，展开清单和请求 |
| 区分业务数据和嵌套调用 | 声明[调用槽位](actions/docs/binding.md#嵌套调用与复用)或[回调](actions/docs/binding.md#回调参数) | [Contracts](contracts/README.md) 按槽位找出嵌套调用 |
| 校验输入和结果 | [声明动作契约](actions/docs/contracts.md)，也可从 [TypeScript 声明生成](actions/docs/contracts.md#从声明生成帮助和校验规则) | [Schema](schema/README.md) 校验值或预检含槽位的任务 |

## 在本地执行

| 手里有什么 | 用 JR | 单独复用 |
| --- | --- | --- |
| 文件、标准输入或字符串参数 | [选择输入方式](inputs/docs/request-files.md#路径与标准输入)，向服务交接文件时另看[托管附件](inputs/docs/request-files.md#托管附件) | [Inputs](inputs/README.md) 读取请求、准备本地附件 |
| 一份请求及其清单或配置 | 用 `global-jr preview` [预览](../docs/composition/invocation.md#从请求得到结果)，用 `global-jr run` 执行。两者都可能加载模块，只用受信项目 | [Local](local/README.md) 查找、绑定并运行动作 |
| 已绑定的动作 | 在请求里[安排同批任务与资源](execution/docs/scheduling.md) | [Execution](execution/README.md) 执行单个动作或批次 |

要在 Node 应用里反复调用函数或清单中的动作，直接用 [Runtime](runtime/README.md) 取业务结果。本地调用无需全局 JR；完整 JR 带示例，运行库需另装。

## 连接和管理服务

- **从终端提交**：用 [`global-jr batch` 提交和查询批次](service/docs/requests/batches.md)，用 [`global-jr execution` 按执行号控制](service/docs/requests/executions.md)。
- **从 Node 连接**：按实例名连接或取业务结果用 [Runtime](runtime/README.md#连接服务)。从源码按地址提交并读整批回执用 [Remote](service/remote/README.md)。
- **跨进程查结果**：用 [Python 包](client-python/README.md) 或 [Rust 包](client-rust/README.md)，按[客户端指南](service/docs/clients/python-rust.md)连接本机服务。
- **按事件或时间触发**：用 [Events](events/README.md) 投递事件，用 [Time](time/README.md) 计算时刻。按使用场景选[服务端规则](service/docs/operations/events.md)或[进程内事件和计时](runtime/README.md#本地事件和计时)。
- **托管动作和规则**：从 [Service](service/README.md) 进入[实例配置](service/docs/operations/instances.md)和[接入预览](service/docs/operations/attachments.md)，由管理员确认修订并[管理服务](service/docs/operations/management.md)。

## 接入和配置工具

| 想做什么 | 用 JR | 单独复用 |
| --- | --- | --- |
| 选择项目或全局命令 | [准备两个命令](../docs/composition/tools.md#运行-jr)，[选择操作范围](../docs/composition/tools.md#选择操作范围) | [Launcher](launcher/README.md) 选择命令环境 |
| 只有关键词或部分需求 | 用 [`search` 筛选本层和直接依赖](manager/docs/search.md)，再逐个查阅用法 | [Manager](manager/README.md) 查找入口、合并声明并筛选候选 |
| 已有一个候选的声明和条件 | 用 [`match` 查看逐组依据](capabilities/README.md#在请求中匹配) | [Capabilities](capabilities/README.md#在-node-中匹配) 直接比较传入的值 |
| 已知依赖别名 | 用 [`show --from` 查原名](manager/docs/query.md#区分提供方和使用方)，再[运行命令](manager/docs/query.md#调用直接依赖的命令)或[调用动作](manager/docs/query.md#查找并调用原动作) | [Manager](manager/README.md) 查询和分派命令；只定位依赖清单用 [Sources](sources/README.md) |
| 已知清单路径 | [查公开入口](../docs/composition/exports.md#查公开入口) · [用 `inspect` 看展开后的清单](manager/docs/query.md#读取展开后的清单) | [Declarations](declarations/README.md) 查入口、文档和引用 |
| 恢复依赖或新增工具 | [按锁恢复](install/docs/dependencies.md#恢复已有依赖) · [接入工具](../docs/composition/tools.md#接入工具) · [部署短命令](install/docs/commands.md#管理独立命令) | [Install](install/README.md) 管理项目依赖与命令链接；只管理 Node 包用 [pnpm](pnpm/README.md) |
| 给插件设默认值 | 用 [`global-jr settings list --in .`](settings/README.md#找到插件和可填字段) 找插件，再[生成模板](settings/README.md#从模板开始)或[共用一个值](settings/README.md#共用一个值) | [Settings](settings/README.md) 按声明[读取分层设置](settings/docs/development.md#从-node-调用) |

只有独立命令树 `.mjs` 时，[按原导出名查询制品](manager/docs/query.md#查询交付的命令和来源)。要向下游提供依赖的命令树，用源码或插件包[挂载命令](../docs/composition/commands.md#组合已有命令)。

## 构建和交付

在终端或请求中用 [Distribution](distribution/README.md) 选择制品。构建和准备资源可能执行作者代码，只处理受信项目。

- **让接收方直接运行或再次组合**：[构建独立命令、发布到本地发行源](build/docs/artifacts.md)或[打包插件和 Node 库](build/docs/package.md)。从 Node 调用构建器用 [Build](build/README.md)。
- **让接收方离线安装**：[制作应用包](delivery/docs/directory.md#制作应用包)或[安装到指定目录](delivery/docs/directory.md)。要从程序打包或只读核对安装，用 [Delivery](delivery/README.md)。
- **核对资源路径**：[声明随包资源](build/docs/resources.md)。要在程序中判断文件是否在指定目录内，用 [Paths](paths/README.md)。

## 组合随版工具动作

在请求里取得工具的返回值，先绑定**完整安装目录**里的动作清单。只有单文件时，先取得[完整发行版](../README.md#第一次运行)。用 [`global-jr check`](launcher/README.md#检查运行环境) 核对 `entry`，用安装版 `readme` 所在目录替换 `/安装根`。

例如，给管理动作取别名 `manage`。在使用方的 `jr.yaml` 中加入以下绑定；已有 `plugins` 时只加别名这一行：

```yaml
plugins:
  manage: /安装根/plugins/just-run/project/jr.yaml
```

在使用方根目录运行 `global-jr deps manage --in .`，核对 `directory` 指向安装根下的 `plugins/just-run/project`。
接着可[查询依赖](manager/README.md#在请求中查询依赖)。获准写入时，先[指定目标](manager/README.md#指定写入目标)，再[组合接入和查询](../docs/composition/tools.md#在请求中组合管理动作)。

绑定其他随版动作时，把下表路径接到安装根下，先[核对本版动作和示例](../docs/composition/tools.md#核对-jr-随版动作)。`plugins/build/jr.yaml` 在安装版提供 `jr-builder`，在源码中则是 [`jr-build`](distribution/README.md#仅限源码开发)。

| 要在请求中做什么 | 相对安装根的清单路径 | 调用示例与约束 |
| --- | --- | --- |
| 构建和交付工具 | `plugins/build/jr.yaml` | [绑定为 `builder` 并核对版本](distribution/README.md#核对动作来源和项目版本) · [生成制品](build/docs/artifacts.md#在请求中选择构建目标) · [查受信源码的模块导入](build/docs/imports.md) |
| 查项目、入口、说明和声明引用 | `plugins/declarations/jr.yaml` | [`describe`、`entry`、`documentation`、`references`](declarations/README.md) |
| 判断一份声明是否满足需求 | `plugins/capabilities/jr.yaml` | [只读动作 `match`](capabilities/README.md#在请求中匹配)，可单独复制整个目录 |
| 将原始参数解析成对象 | `plugins/cli/jr.yaml` | 绑定为 `cli` 后用 [`$cli.command`](cli/docs/inputs.md#在组合请求中解析参数) |
| 提交、查询或控制托管工作 | `plugins/just-run/service/jr.yaml` | [`request`、`query`](service/docs/requests/actions.md) · [按执行号控制](service/docs/requests/executions.md#程序入口) · [跨项目续查](../examples/service/README.md) |
| 定位本机语言包 | `clients/python/jr.yaml` 或 `clients/rust/jr.yaml` | 以 `{}` 调用 [`locate`](service/docs/clients/python-rust.md) |
| 上报观测值或事件 | `plugins/events/jr.yaml` | [`observe`、`emit`](events/README.md#向已有服务上报) |
| 计算下次巡检时刻 | `plugins/time/jr.yaml` | [`after`](time/README.md#在请求中试算) |

## 可选项目

以下项目单独交付，按各自说明准备环境。有 JR 入口时可[接入项目](../docs/composition/tools.md#接入工具)。已接入时，用 [`deps` 定位本机说明](manager/docs/query.md#读取查询结果)。

[审阅和测量](#审阅和测量) · [连接外部工具](#连接外部工具) · [媒体工具](#媒体工具)

### 审阅和测量

- **查文档是否可达**：[文档审阅](extensions/document-review/README.md)的 `review` 从指定入口检查页面、长行和长段落。
- **排查交付依赖**：[项目审阅](extensions/project-review/README.md)的 `review` 提示目录外依赖、未声明的包和待核实项。
- **在临时工作区测回调耗时**：[开发探针](extensions/development-probes/README.md)提供 `workspace` 和 `measure`。
- **记录本机统计**：在 Node 应用中导入 [Metrics](extensions/metrics/README.md)，用 SQLite 短连接读写统计。
- **监测 CPU、内存和 NVIDIA GPU**：用 [System Monitor](extensions/system-monitor/README.md) 查快照、取样或持续记录。

### 连接外部工具

- **查 Windows Verge 服务模式的连接摘要**：[Mihomo](extensions/mihomo/README.md) 的 `mihomoSummary`。
- **查询本机网关账户或转发已编码请求**：[Magpie](extensions/magpie/README.md) 的命令 `jr-magpie` 和动作 `native`。
- **对文本或媒体判题**：[System One](extensions/system-one/README.md) 的命令和默认动作都叫 `system-one`，可自选发送和统计动作。
- **分享文件或 JR 附件**：[Object Store](extensions/object-store/README.md) 的 `object` 使用私有 Cloudflare R2，可凭回执取回单件。

### 媒体工具

- **比较图片、定位原件、查颜色或运动**：[Image Kit](extensions/image-kit/README.md)（`image`）。
- **从实验表、向量或频谱绘图**：[Plot Kit](extensions/plot-kit/README.md)（`plot`）。
- **初筛切镜、补取邻帧或截短片**：[Video Kit](extensions/video-kit/README.md)（`video`）。
- **测量电平、起音、频谱和声画时差**：[Audio Kit](extensions/audio-kit/README.md)（`audio`）。
- **盲选图片、明选方案、收回批注**：[Pick Board](extensions/pick-board/README.md)（`pick`）。

媒体项目可单独接入或[组合使用](../examples/media/README.md)。其中音频、视频、图像和绘图动作默认逐次启动 Python；在同一 Node 应用中连续串行调用时，可以[用源码复用进程](native-process/docs/python.md#用同一个动作比较)。
