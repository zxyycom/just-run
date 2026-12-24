# JR Settings 怎样统一取值方式，又让各插件的配置互不影响？

状态：讨论中 · 更新：2026-12-24

## 起因

维护者希望项目 A 的上传命令和项目 B 的 Node 客户端共用存储配置。今天用系统钥匙串，明天换成自己的程序，只改一处，甚至不用 JR 或 Object Store 作者知道这个实现。

[JR Settings](../../../plugins/settings/README.md) 已能管理普通设置和凭据引用。**谁能取值、何时取值、如何让 OSS 两个入口共用它**仍在讨论。[统一设置决策](../decisions/261224-unify-plugin-settings.md)包含这个后续方向。现有 OSS 用法见[选择存储配置](../../../plugins/object-store/README.md#选择存储配置)。

## 思路怎么变了

以下是早期离线对照（Linux、Node 26.8.2、JR `f257ff8`），使用隔离目录、合成数据和模拟存储。它们解释为何调整方案，不代表新接口已经交付。

### 每个插件一个目录，按需读取

维护者起初考虑按顺序合并文件。[清单的 `$merge`](../../projects/manifest.md#复用声明)能复用项目内声明，但不知道哪个用户、哪个执行端可以选哪些文件。两个项目使用不同 `JR_HOME` 时，[OSS 命令](../../../plugins/object-store/actions.ts)已能读同一个用户配置；省略原件根目录时，同名文件却分别读到 4 和 7 字节。共享用户偏好与共享工作目录是两件事。

把同一个 OSS 插件分别挂成 `object` 和 `storage`，两边默认都读到 4 字节，指定 `work` 都是 8 字节，另一个损坏配置只在选中时出错。因此用稳定标识而非挂载名分隔插件，只读选中的配置。不同作者的同名插件应能各自读写，坏掉一份不影响另一份。目录分开防误读误写，不是进程沙箱。

### 从命令行开始填写配置

只导出完整 Schema，用户还得找路径、关联编辑器，而且会被要求在每层重复填必填项。早期手写规则对照中，只写 `quality: 90` 的文件合法；要求最终有 `format` 时，另一层补齐前完整检查失败，补齐后通过。把默认质量写成生效行又会固定旧默认值。

由此采用[一份声明派生文件提示与生效校验](../decisions/261224-derive-settings-files-from-one-schema.md)。Settings 从[命令提供方](../../../plugins/README.md#区分提供方和使用方)取对应版本，生成只含注释的模板，用[首行注释](https://github.com/redhat-developer/yaml-language-server#using-a-modeline)关联本地 Schema。操作见[从模板开始](../../../plugins/settings/README.md#从模板开始)，离线复验见[核对插件设置](../../testing/projects.md#核对插件设置)。

### 密钥只在设置中留下引用

换 OSS 的 `work` 配置能换桶，[签名身份](../../../plugins/object-store/r2.ts)仍来自同一对环境变量。维护者希望能换取值逻辑，而不只是在内置的几种来源中选。直接在业务设置中写模块路径又会让普通文件决定执行什么代码。

用[现有校验器](../../../plugins/schema/index.ts)给合成字符串标 `writeOnly: true`，校验后仍能序列化原值。改为只接受 `credentials: {from: work-r2}` 这样的引用能拒绝明文、空名和额外字段，却不能拒绝形状正确但未获授权的名字。因此[凭据字段声明](../../../plugins/settings/README.md#选择字段声明)只解决输入和展示；真正取钥仍须由[受信执行端](../decisions/261222-keep-r2-access-at-delivery.md)另行核准。

## 当前判断与下一步

### Settings 可以配置哪些插件

维护者倾向让 Settings 管理取值插件，业务设置只选绑定。以下是提案，不是可用的配置语法：

1. 受信执行端显式启用实现，例如 `keychain`。安装普通插件、在当前目录放同名模块，都不能取得这个权限。
2. 用户把实现和静态参数绑定为 `work-r2`，限定给指定 OSS 插件、配置 `work` 和字段 `credentials`。提供方校验参数，接收取消信号；多步取值写在提供方内。
3. OSS 引用 `work-r2`。执行端按实际装配的身份检查授权，把账户、桶、授权域和引用成组选择，不接受请求自报身份或当前目录改写目标。换实现只改绑定，其他插件要复用仍须单独授权。

### 一种引用，两种交付方式

只在插件声明允许的位置解释 `from`。拟按下表交付，选中的提供方缺失、未获授权或结果无效时明确失败，不切换身份。

| 场景 | 拟采用的行为 | 离线证据与边界 |
| --- | --- | --- |
| 普通偏好 | 先选来源，再用[只读回调](../../plugins/binding.md#回调参数)等方式取得可校验的普通值 | [运行库实验](../../plugins/runtime.md#纯代码装配与释放)中显式质量 75 跳过取值，省略时回调一次得到 90，120 被拒；函数不能作为动作的 JSON 结果 |
| 凭据 | 受信入口在进程内传递延迟取钥函数，同批首次联网或签名时共用一次打开。密钥不进动作输入输出、快照、日志或回执 | 临时函数表配合 [`confirmedLinks`](../../../plugins/object-store/access.ts)，同一引用切换两种模拟签名器均生效，未命中不打开，缺实现报错。只验证了本地确认后的出链 |

**下一步**：先用受信 Node 调用方传入的函数表验证完整上传，再确定 CLI 如何定位用户选定的受信导出。对照换绑定、未授权、取消和并发；帮助、检查及全部命中本机确认的准备应不取钥。仅能签名的服务是否覆盖各项操作，还需逐项验证。

### OSS 的调用层次

维护者希望保留两种用法：Node 显式传完整参数即可独立运行；需要默认值时，由 OSS 选择并转换配置，Node 与 CLI 共用，CLI 另管命令行输入输出。[客户端](../../../plugins/object-store/access.ts)一次准备一件，[命令](../../../plugins/object-store/actions.ts)能整批处理，不能把整批改成循环调用单件接口。

- **来源有别**：默认、`--profile work`、`--env` 三次 `check` 分别读到 4、6、9 字节，`$store.check` 读到 9 字节。没有凭据时，`put --env` 能准备已确认文件，新文件则在发请求前失败。授权和取钥时机不能靠叠加所有来源解决。
- **转换可复用**：用独立的 [`access.mjs`](../../../plugins/object-store/build.ts) 显式传参，无配置也能准备 4 字节模拟对象。实验中把 [`storageProfile()`](../../../plugins/object-store/settings.ts) 的 `OBJECT_STORE_ACCOUNT` 等字段转成 `createObjectStore` 的 `account` 等参数。默认和 `work` 指向同一目标时，Node、改挂后的 CLI 四次都返回相同引用；指定不存在的名称时报错。这只验证了字段转换。
- **待定**：如何选择默认配置？新旧位置同时存在时如何保留原路径和显式 `--env` 的行为？用两个项目切换绑定后，应能验证两端共用新来源，显式参数和[托管授权](../../../plugins/object-store/integration.md#传递原件和引用)保持独立。

### 多文件合并和部署限额

[Image Kit](../decisions/261219-resolve-media-presets-before-rendering.md) 可以覆盖质量偏好，但同时适用的输出上限要保留较严者。同理，[OSS #13](https://github.com/zxyycom/just-run/issues/13) 要让部署方调整限额，不是让普通请求提额。业务插件应能取得判断硬限制所需的原始约束。

对照中重复引用同一文件 33 次，CLI 在[原件检查](../../../plugins/object-store/originals.ts)拒绝，JR 动作先被[静态声明](../../../plugins/object-store/jr.yaml)拒绝。拟保留默认单件 10 MiB、每批 32 个位置、去重后 64 MiB；受信部署方调到 64 个位置后，两端和[回执复查](../../../plugins/object-store/references.ts)都应接受第 33 个位置。哪些限制在预览时可见，哪些只能由执行端检查？大文件还需独立验证内存预算和原件版本保护。

### Change 分工

按名称查[在办计划](../../../changes)；已结项的计划从 Git 历史恢复。当前用法见 [JR Settings](../../../plugins/settings/README.md)。

| Change | 负责的问题 | 依赖 |
| --- | --- | --- |
| `resolve-plugin-settings` | 普通设置、分层管理、文件 Schema 和独立 Node 解析 | 独立验收 |
| `bind-settings-providers` | 用户配置取值插件，按授权引用、按需取钥 | 复用普通设置的字段与作用域 |
| `share-object-store-defaults` | OSS 的 CLI 与 Node 默认入口共享目标和取钥方式 | 用前两项做端到端验收 |
| `fetch-object-from-receipt` | [凭单件回执取回文件](261224-object-retrieval.md) | 可沿用现有配置 |
| `configure-object-store-limits` | #13 部署限额与大文件交付 | 独立于通用设置和下载 |
| `defer-optional-plugin-bindings` | [#11 缺少可选回调包时仍能使用其他分支](261224-optional-plugin-bindings.md) | 独立于 Settings，不是现有 PR 的接收条件 |

后三项没有先后依赖。多项改到 OSS 时，后落地的一项还要复验既有入口的回执限制和取钥时机。
