# Tasks

先核对展开后的信息去向，再分工迁移；待搜索和文档定位可用后，以真实入口和离线制品验收。

## Readiness

- [x] 0.1 对照 [设计](design.md)复核手写字段、共用声明、仅有帮助的节点和旧输入夹具。确认已有目录及资源改动，和另两项 Change 划分 Manager 清单、查询文档、清单规范与 Skill 的编辑范围。

## Implementation

- [x] 1.1 根与核心：迁移两棵根命令共用的声明、核心清单（含 Manager 的 `settings.yaml`）和 Skill 命令。保留选源、参数位置、受信加载、写入和授权提示；为 CLI 的 `command` 动作补用途和回调专题链接。
- [x] 1.2 作者示例与说明：迁移笔记项目和 CLI 输入示例，核对回调替换、分组、引号与现有多样本。同步清单写法、CLI 帮助、查询读法和随版指引，区分推荐写法、旧帮助及类型生成信息。
- [x] 1.3 扩展：迁移九份清单及相应用法，逐项核对读写、计费与重试风险。落实 `systemSeries` 的上限、描述和绘图链接，接入 Pick Board 拼版专题，核对随包示例与资源。

## Verification

- [x] 2.1 复查自有声明和展开结果；核对两种根入口、Local 两个命令和 System One 检查与发送的提示。用 [命令树](../../tests/projects/command-tree.test.ts)与[改挂用例](../../tests/projects/mounts.test.ts)验证两种帮助、用途不重复、示例路径及无业务调用。
- [x] 2.2 联验本地发现：按[核心插件范围](../../docs/development/documentation.md#核对核心插件说明)逐个查名称和描述，核对种类和来源。按设计对照短序列 60/61 秒、快照和详情样本，检查实际章节；不执行采样或发送。
- [x] 2.3 对照[旧声明查询](../../tests/installation/discovery.test.ts)、[类型生成](../../tests/distribution/declarations.test.ts)和[制品描述](../../tests/distribution/descriptions.integration.ts)核对旧信息可读。仅用隔离输出核对 JR 随版 Skill、笔记示例及独立插件包的文档与资源，不以源码测试代替制品证据。
- [x] 2.4 逐项交接前核对[项目知识维护](../../docs/records/README.md#交付前反查)，将稳定用法交给相应正文，向主代理报告决策核对结果、实际命令、平台、跳过项及源码与制品证据；只在验收和交接完成后勾选。
