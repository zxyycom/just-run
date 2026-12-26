# Design

用具体用途命名 JR 的输入、来源和提供方。

## Context

同名 project 字段代表发行名称、清单、构建目录、作者调用参数和入口提供方，容易误认为同一模型。依据[现有组合设计](../../docs/development/composition.md)和本次确认的迁移边界。

## Goals / Non-Goals

新写法能区分各个角色，用户已有声明、授权、制品与原单仍按原义读取。不发布、不切换真实安装和服务，不改调度内核。

## Decisions

### Intended Change

按角色迁移读写边界，新输出用新字段。安装结果中实际指向清单的 projects 数组改为 manifests，引用分析中的清单种类改为 manifest。旧输入在相应边界归一化，不用全局替换。授权和冻结内容的身份必须可重放，持久化细节与用户概念分开。

### Resulting Impacts

同步解析、可见性、构建制品、文档示例、CLI、测试及旧格式读取；不改已安装路径、外部工具契约、冻结键和旧件。验收：新输入能完成构建、查询、安装和托管；旧配置不被隐式重写，旧件继续可读，歧义输入拒绝，保留历史任务的绑定身份。

直接接入源码时，开发授权还覆盖整份提供方清单。用历史输入独立核对摘要，只允许已验证的具名依赖更换字段拼写；版本、来源、别名和普通数据的变化仍须重新确认。新版审阅动作消费旧版的清单引用时应给出与新版相同的越界报告。

## Risks / Trade-offs

同名字段不能互换。读取旧制品不能放松版本与权限核对，保留安装路径和兼容读取。只迁移有明确含义的项目术语，不重写历史记录或外部 API。

## Open Questions

无。

## 验收证据

- Linux x86_64，Node 26.8.2、Bun 1.4.4、pnpm 11.9.0。`node --test tests/hosting/{attachments,host-bindings}.test.ts tests/projects/project-review.test.ts` 通过 28 项。历史授权摘要独立计算；更名后能重载，更改来源、别名或版本仍拒绝。
- 用旧版与新版声明制品对照引用审阅；`node tests/service/embed-runtime.integration.ts --cost` 离线安装消费包，核对类型、按名和按地址调用、切版及原单续查。
- 分别用 Node 运行 `tests/distribution/` 下的 `descriptions`、`root-manifest`、`artifact-build`、`artifact-version`、`resources`、`attachment-delivery` 集成文件，及安装领域 `environment`、`manage-tools`，覆盖旧制品、转导、构建和隔离升级。
- 从 `f64e2a5` 与对应调度内核导出干净副本并按锁离线恢复。带 Magpie、Mihomo、System One 的全量常规门禁通过 14/14。用 `bun run build` 的产物再构建一次；第二轮通过 `bootstrap`、`tool-actions`、`management-author`、`service-delivery`，包含回环服务切版后续查原单。
- `bun run release --check-version`、`bun run release <新目录>` 验证 0.3.0 本地候选，含新装和受管升级。候选目录中 `sha256sum --check --strict SHA256SUMS.txt` 通过三项。未推送、发布或切换真实服务。
- [迁移表](../../docs/development/composition.md#为什么还有-project)、[授权恢复](../../docs/hosting/recovery.md#迁移服务清单路径)和[命名决策](../../docs/records/decisions/261226-name-inputs-by-role.md)承接后续维护。
