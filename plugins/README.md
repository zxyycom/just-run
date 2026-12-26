# 按用途查找工具

已经接入工具？用 `jr --help` 看当前命令，或[选择查询范围](../docs/plugins/query.md)查公开入口。只有构建出的独立命令树 `.mjs` 时，直接[查询交付的命令和来源](../docs/plugins/query.md#查询交付的命令和来源)。

一个函数可以直接导入、接到命令或声明为动作。按实际用法准备依赖：

- **直接用**：[内置能力](#内置能力)中的清单语法和管理命令无需另装插件。
- **在请求里调用**：完整发行版带有[工具和客户端动作](#组合随版工具动作)，先在使用方的 `plugins` 中绑定。
- **按需接入**：[可选项目](#可选项目)单独交付，按各自说明准备环境。
- **从 Node 导入源码**：按[调用入口](../docs/development/guide.md#单独消费源码入口)选择依赖，或[按职责](../docs/development/guide.md#按职责定位实现)找到各包的 README。

## 内置能力

- **声明多级命令**：在 `exports.cli` 写[签名和选项](cli/README.md)，可直接调用函数。
- **复用命令和动作**：文档内用 [`$/defs/…`](../docs/projects/manifest.md#复用声明)。跨项目可[按别名运行命令](../docs/projects/commands.md#调用直接依赖的命令)或调用 `$别名.动作名`。要向下游提供命令，再用 [`别名#cli/命令` 挂载命令树](../docs/projects/commands.md#组合已有命令)。
- **在组合请求里读输入**：用局部动作 [`$input`](../docs/plugins/binding.md#项目入口) 读取命令参数或调用者传入的值。
- **读取 YAML 或 JSON**：按[文件格式](../docs/execution/requests.md#文件格式)解析文本。清单和请求中的[引用与合并](../docs/execution/requests.md#引用与合并)由 DSL 展开。
- **根据 TypeScript 声明生成帮助和校验规则**：构建时读取动作的 [`declaration`](../docs/plugins/contracts.md#从声明生成帮助和校验规则)。

### 默认全局命令

- **查找和调用**：[查直接依赖和公开入口](#选择查询范围) · [按别名执行](../docs/projects/commands.md#调用直接依赖的命令)。
- **管理插件设置**：在项目根目录用 [`global-jr settings list --in .`](settings/README.md#找到插件和可填字段) 查可配置的插件，再[填写配置](settings/README.md#从模板开始)或为多个插件[共用一个值](settings/README.md#共用一个值)。
- **构建与发布**：[生成制品或发行清单](../docs/distribution/build.md)。
- **接入工具**：[接入项目](../docs/installation/start.md#安装项目) · [部署短命令](../docs/installation/commands.md#管理独立命令)。
- **在终端托管一批请求**：`global-jr batch` [提交和查询](../docs/hosting/batches.md#根据回执继续)，`global-jr service` [管理服务](../docs/hosting/management.md#管理服务)。
- **在常驻实例启用动作和规则**：[配置实例](../docs/service/instances.md)后用 `global-jr service manage preview-attach` 检查[项目入口](../docs/service/attachments.md#接入监测项目试跑余额提醒)，由管理员确认修订。

## 组合随版工具动作

运行 `global-jr check`，用返回的 `readme` 所在目录替换下方的 `/安装根`。只有单文件、缺少 `readme` 时，先取得同版[完整发行版](../docs/installation/start.md#运行-jr)。

以下是**完整安装目录**内的路径。在工具项目的 `jr.yaml` 中按需加入以下绑定。已有 `plugins` 时把别名写在该映射下：

```yaml
plugins:
  builder: /安装根/plugins/build/jr.yaml
  manage: /安装根/plugins/just-run/project/jr.yaml
```

在工具项目根目录按别名[核对来源](../docs/plugins/query.md#读取查询结果)。例如，绑定了 `builder` 时，用 `global-jr deps builder --in .` 查 `directory` 和 `entries`。

用 `global-jr show build --from builder --kind action --in .` 查[构建动作](distribution/README.md)的契约。确认所需动作后，在请求中[生成制品](../docs/distribution/build.md#在请求中选择构建目标)或[接入并查询依赖](../docs/installation/start.md#在请求中组合管理动作)。

[管理入口](manager/README.md) `manage` 提供 `deps`、`show` 和 `inspect` 等动作。写入依赖时必须显式指定 `in` 或 `global: true`。运行依赖的命令请用 `global-jr exec`。

其他随版项目也按上面的路径写法绑定。以下路径相对于安装根：

- **读取项目声明与文档入口**：绑定 [Declarations](declarations/README.md) 的 `plugins/declarations/jr.yaml`，调用 `describe` 查项目或 `entry` 查公开入口。
- **核对源码依赖**：用 Declarations 的 `references` 列出声明引用；受信源码可再用构建插件的 [`imports`](../docs/distribution/imports.md) 查询模块导入。
- **定位语言包**：绑定 `clients/python/jr.yaml` 或 `clients/rust/jr.yaml`，以 `{}` 调用 `locate`。见[客户端指南](../docs/service/clients.md)。
- **解析原始命令行参数**：将 `plugins/cli/jr.yaml` 绑定为 `cli`，在 YAML 请求里用 [`$cli.command`](cli/inputs.md#在组合请求中解析参数)。只声明命令树时直接用 `exports.cli`。
- **提交和查询托管请求**：绑定[服务客户端](service/README.md) `plugins/just-run/service/jr.yaml`，调用 [`request` 或 `query`](../docs/hosting/batch-actions.md)。[离线试跑](../examples/README.md#两个项目共用一次提交)。
- **上报事件或计算下次巡检时刻**：绑定[事件动作](events/README.md#向已有服务上报) `plugins/events/jr.yaml` 或[时间动作](time/README.md) `plugins/time/jr.yaml`。仅在进程内使用时，见[Node 库](runtime/README.md#本地事件和计时)。

## 可选项目

源码中的 `extensions/` 只用于整理扩展项目，不是交付开关；各项目的交付方式仍按其说明选择。

以下项目单独交付。已接入时，在项目根目录用 `global-jr deps <别名> --in .` 查 `directory`，从[本机目录](../docs/installation/start.md#查阅本机文档)打开随包资料。全局接入时省略 `--in .`。

还没接入时，按手册准备环境并[接入项目](../docs/installation/start.md#安装项目)，再查实际挂载名和依赖别名。安装版中的源码手册链接需要联网。

- [文档审阅](extensions/document-review/README.md)（动作 `review`）：按指定的阅读入口与文件范围提示不可达页面、长行和长段落。
- [项目审阅](extensions/project-review/README.md)（动作 `review`）：按清单与模块导入提示目录外依赖、未声明的包和待核实项。
- [开发探针](extensions/development-probes/README.md)（动作 `workspace`、`measure`）：在临时工作区调用动作，测量一组回调的耗时。
- [System Monitor](extensions/system-monitor/README.md)（`systemSnapshot`、`systemSeries`、`systemWatch`、`systemRecord`）：查看 CPU、内存和 GPU，连续记录性能。
- [Mihomo](extensions/mihomo/README.md)（`mihomoSummary`）：读取 Windows Verge 服务模式的连接摘要。
- [Magpie](extensions/magpie/README.md)（命令 `jr-magpie`、动作 `native`）：查询本机网关账户、转发已编码请求。
- [System One](extensions/system-one/README.md)（命令和默认动作都叫 `system-one`）：对文本或媒体判题，自选发送和统计动作。
- [Object Store](extensions/object-store/README.md)（`object`）：通过私有 Cloudflare R2 分享文件或 JR 附件，凭回执取回单件。

### 媒体工具

- [Image Kit](extensions/image-kit/README.md)（`image`）：比较图片、定位原件、查颜色或运动。
- [Plot Kit](extensions/plot-kit/README.md)（`plot`）：从实验表、向量或频谱绘图。
- [Video Kit](extensions/video-kit/README.md)（`video`）：初筛切镜、补取邻帧或截短片。
- [Audio Kit](extensions/audio-kit/README.md)（`audio`）：测量电平、起音、频谱和声画时差。
- [Pick Board](extensions/pick-board/README.md)（`pick`）：盲选图片、明选方案、收回批注。

媒体项目可单独接入或[组合使用](../examples/media/README.md)。其中音频、视频、图像和绘图动作默认逐次启动 Python；在同一 Node 应用中连续串行调用时，可以[用源码复用进程](../docs/plugins/native-processes.md#用同一个动作比较)。

源码项目可单独试用或[打包给其他项目](../docs/distribution/package.md#交付可组合的插件包)。绑定自己的动作见[插件开发](../docs/plugins/binding.md)。

## 选择查询范围

在项目根目录运行 `global-jr show --in .` 查本项目的公开入口，`global-jr deps --in .` 查直接依赖。省略 `--in .` 则查全局环境。查其他版本时，[指定项目、发行源或已下载版本](../docs/plugins/query.md#选择查询范围)。

命令可能已改名。查原名时用 [`show --from <别名>`](../docs/plugins/query.md#区分提供方和使用方)；只有独立命令树时用 [`show <原名> --artifact <文件>`](../docs/plugins/query.md#查询交付的命令和来源)。

## 读取查询结果

`deps <别名>` 的 `directory` 指向实际目录，`entries` 列出提供方的原入口。`show <名称>` 给匹配项详情；同名时用 `--kind cli` 或 `--kind action` 区分。字段见[读取查询结果](../docs/plugins/query.md#读取查询结果)。
