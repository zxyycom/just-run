# Tasks

从本地清单解析开始。官方 `jr` 完成自构建、安装和发现后，再接入外部工具。验收时按[场景](resources/acceptance.md)记录可复跑的证据。

## Readiness

- [x] 0.1 核对[负责入口](proposal.md#affected-owners)、[实施前基线](resources/readiness.md)与样例，确认首步能从源码验证。
- [x] 0.2 审计[设计边界](design.md#decisions)与[成功标准](proposal.md#success-criteria)，核对命令归属、回调校验、版本恢复和各项验收的先后依赖。

## Implementation

- [ ] 1.1 从源码 CLI 接入本地清单，分离 YAML 解析与请求展开。处理作用域、套装、别名、默认与具名导出，通过[本地解析](resources/acceptance.md#本地解析)。
- [ ] 1.2 用根 `jr.yaml` 组合 CLI 输入、业务动作与输出。隔离调用参数，按入口打包，完成[两轮构建](resources/acceptance.md#本仓自构建)。
- [ ] 1.2.1 接入可选声明生成插件，区分[回调占位与实际参数](resources/manifests.md#回调参数)，输出校验规则与静态帮助。
- [ ] 1.3 由随附插件处理发布、下载、安装、更新和版本管理。实现本地与 HTTPS 来源、平台选择、摘要校验、按锁重装和失败回退。
- [ ] 1.4 提供离线列表、单项帮助和使用示例，保留批次查询。支持本机公开命令与显式链接，完成[首次安装与发现](resources/acceptance.md#首次安装与发现)。
- [ ] 1.5 用 mdpeek 验证同一实现的命令与动作，完成[独立交付](resources/acceptance.md#独立交付与发现)。
- [ ] 1.6 适配 Decision 原生命令，保留结构化输出、诊断与退出语义。
- [ ] 1.7 为 Generate 提供独立清单，将导出接入本地与托管实例，验证工厂配置与版本激活。

## Verification

- [ ] 2.1 从空目录复跑两轮构建与首装，核对[入口裁剪](resources/acceptance.md#按入口裁剪)、[回调校验](resources/acceptance.md#声明与回调)、mdpeek 命令可见范围及并发与嵌套隔离。
- [ ] 2.2 对照 Decision 的[只读查询](resources/acceptance.md#原生适配)，核对参数边界、空结果、警告和失败。
- [ ] 2.3 复跑[安装与选版](resources/acceptance.md#安装与选版)和[托管恢复](resources/acceptance.md#托管恢复)，核对版本、摘要和上游提交次数。
- [ ] 2.4 将稳定行为归入使用、插件与托管文档，交接长期取舍。按[维护入口](../../README.md#维护与复跑)检查类型、构建与受影响工作流，核对文档示例及链接。
