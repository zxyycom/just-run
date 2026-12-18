# 五项计划的并行顺序

先从现有接口启动五项独立工作，再按下列交接点合并。每项的任务与验收以本项计划为准；其他计划结项后，从公开说明和已交付样本接续。

## 开工证据

JR `269db47`，Windows、Node.js 24.20.0、pnpm 11.9.0、Bun 1.4.0。执行 `pnpm run check` 以及下表中的 `node workflows/<名称>.ts`，均退出 0。它们说明旧行为可以复测，新增能力按各计划的 Verification 另验。

| 范围 | 已通过的基线工作流 |
| --- | --- |
| 描述和交付 | `command-tree`、`structured-cli`、`schema-inputs`、`declarations`、`plugin-package` |
| 查找和选版 | `discovery`、`mounts`、`environment`、`versions`、`package-project` |
| 嵌入和调度 | `composition`、`scheduled` |
| 托管与接续 | `service-client`、`host-bindings`、`host-triggers`、`recover` |

## 从哪里开始

| 计划 | 可以先做的工作 | 主要写入范围 |
| --- | --- | --- |
| `describe-project-capabilities` | 对照入口详情和挂载帮助，确定结构化示例兼容用例 | 声明插件、CLI 公共帮助、查询展示与项目清单说明 |
| `optimize-command-discovery` | 复测显式命令、完整枚举和重复调用 | `src/discovery.ts`、`src/project.ts`、`src/environment.ts` 与加载缓存 |
| `embed-jr-runtime` | 用本地包验证 JS 和 TS 直接装配动作 | 包入口、类型、`src/runtime.ts` 和嵌入用法 |
| `compose-resident-services` | 先打通空实例、接入预览和受信授权 | 服务项目、宿主、时间与事件插件、现有服务端及客户端、托管说明 |
| `call-jr-from-other-languages` | 用已有计数服务验证原单查询 | Python 与 Rust 客户端、共用样本、两种语言的调用说明 |

集成人统一维护根清单、依赖与锁、共享声明读取、构建和随版资源、README 及 Skill。各项交付最小改动需求和样本。若两项同时需要修改同一文件，先指定唯一写入方再合并。

## 何时集成

1. **入口与绑定**：描述方提供入口种类、挂载名、默认选择和示例；发现方按选定环境与修订给出唯一目标。声明查询按需读取描述，不触发初始化。服务与嵌入库验证同名隔离和换版。
2. **服务与调用方**：服务方维护 HTTP 契约、实例选择、授权和提交身份。嵌入库先连显式地址，默认实例发现就绪后再测按需连接。两种外部语言先按既有协议交叉查询，描述可用后再验证类型提示。协议改动由服务方合并并回归旧客户端。
3. **安装版**：在隔离环境给同一计数动作传 `hello`。CLI、本地库、服务和两种语言均应得到业务值 5。换回调、切换同版实现、丢失首个回包后，分别核对真实调用次数和原单。按[开发验证入口](../../../docs/development.md#维护与复跑)复查类型、两轮自构建和干净安装。

尚未收到上游样本时可用局部替身开工。涉及真实互操作的验收必须等对应接口可用后再勾选。每项结项前确保其公共说明已随相应制品交付。

## 并行边界

`reduce-action-handoff-cost` 可记录性能基线；常驻 Worker 和新编码以独立测量结果为前提。Agent 脚本预注册、列表筛选和多租户不阻塞本批。
