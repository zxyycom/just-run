# Design

按实际用法组合设置与 JR，消除已复现的入口间干扰。

## Context

读取设置的用户希望直接用动作计算默认值。当前两套包要求使用者自行选包；仅检查声明也会加载编辑器。分派、作者命令和部分业务插件存在类似的无关前提。依据[现有组合设计](../../docs/development/composition.md)和本次确认的迁移边界。

## Goals / Non-Goals

受信配置可在字段内调用动作，也能保留整份请求。只选分层解析、声明校验、命令分派、离线检查和回执定位时不执行无关逻辑。不发布、不切换真实安装和服务，不改调度内核。

## Decisions

### Intended Change

内联只解释原本不接受对象的普通顶层字段，结果为该字段值；既有对象数据不猜测。沿用受信全局清单和本地单次请求，按 first 复用；整份请求继续支持 each。声明、分层解析和业务函数按使用目的暴露，不要求单独发行。

### Resulting Impacts

同步声明发现、CLI 预检、业务异步读取、随版制品、开发清单、锁、既有用法与文档。保持普通对象语义、授权、既有请求文件和独立命令行为。验收：普通字段由受信全局或用户层单键动作按需取值，既有合法对象数据不执行；显式覆盖、查看和拒绝路径不执行。保留多字段和频率选择。离开仓库可使用默认包和单项入口。

只看外层动作名会漏掉组合内的部署。受信入口在每次绑定时按动作所属清单拒绝这些目标，不能装载同名本地模块。对照同一组合只部署无关动作的情形。核对消费者时，区分预设、文件参数已覆盖质量、模型筛选无候选和一次操作分步取值。

拼版动作的请求文件由 Python 读取，沿用原来的目录和 YAML 规则。不能为检查质量而套用命令行的 1 MiB 上限，也不能让设置计算前后两次读取拿到不同的文件。在单次与复用传输中允许 Python 在解析后向当前调用[补取字段](../../docs/plugins/native-processes.md#传输与失败)。命令或参数对象中已有的信息仍由直接调用方判断。

## Risks / Trade-offs

只在命中所需字段时执行，不能让普通目录或凭据触发动作。旧单独请求与内联值在同层重叠时，保持同层字段优先。异步改造不能拖慢同步预检或提前发送业务回调。

## Open Questions

无。

## 验收证据

- Linux x86_64，Node 26.8.2、Bun 1.4.4、pnpm 11.9.0、Python 3.14.7。按[设置契约](../../docs/testing/projects.md#核对插件设置)核对只装单项入口、随版包跨副本深度、显式覆盖、静态必填缺项和已部署的组合。拒绝时不导入目标模块。
- `node --test tests/integrations/media-settings{.test,.integration}.ts` 通过 9 项。实际拼版的预设、文件、默认动作分别得到 80、89、62；超过 1 MiB 的动作文件仍可用。Image Kit 目录 `bun run test` 通过 35 项。
- 分别用 Node 运行 `tests/integrations/` 下的 `native-processes`、`native-idle`、`media-stdin`、`object-store-cli` 集成文件，核对队列、进程回收、输入与本地制品。不访问真实存储或发送通道。
- 从 `f64e2a5` 与对应调度内核导出干净副本，不含旧设置包。离线运行 `bun run setup:dev`、`bun run setup:plugin extensions/magpie extensions/mihomo extensions/system-one`、`bun run check`（含这三个插件）和 `bun run gate --all --plugin extensions/magpie --plugin extensions/mihomo --plugin extensions/system-one`，14/14 通过。
- `node plugins/extensions/system-one/test/consumer.integration.ts <第二轮构建目录>` 验证 Magpie 原生入口、System One 独立检查和未装 Magpie、Metrics 时的离线调用。仅用合成通道。
- [迁移说明](../../plugins/settings/development.md#改用-node-包交付)和[默认入口决策](../../docs/records/decisions/261226-resolve-settings-actions-at-default-entry.md)承接后续维护。
