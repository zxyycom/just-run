# Design

共用与专属使用同一解析器，分别选择参与的字段。

## Context

[字段共用决策](../../docs/records/decisions/261224-share-settings-by-field.md)要求显式选择。环境变量映射另由声明决定。

## Goals / Non-Goals

管理命令可以集中编辑已安装命令的共用值。业务入口仍按需传声明，不由核心向动作注入值。

## Decisions

### Intended Change

使用全局、用户、调用目录三根。先合并各根的共用值，再合并各根的专属值，映射环境变量和显式参数优先。凭据只允许受信层引用。专属 profile 必须存在。

### Resulting Impacts

管理入口汇总当前命令环境的共用字段，冲突时拒绝猜测。普通解析只处理当前声明允许的字段。包名推导限实际提供方，安装后无需访问作者目录。

## Risks / Trade-offs

共用文件可能包含其他命令环境的字段。保留未知内容，无法安全修改时拒绝写入。

## Open Questions

无。受信取值与媒体用户接入分别验证。

## Implementation Observations

Linux x86_64，Node 26.8.2、Bun 1.4.4。合并工作区运行 `bun run gate --all` 通过 11/11。

- 复核发现 `shared.yaml` 可作合法插件 ID。为保留专属目录，共用设置和 Schema 分别取名 `.shared.yaml`、`.shared.schema.json`。回归覆盖同名目录、受限层跳读、共用与专属文件的受信根检查、冲突、命名配置、未知字段保留及撤销。
- 隔离用户目录内运行 `bun run build` 和随版 `pack`。省略 ID 的包移走作者目录后，重挂为 `query` 仍报告 `@sample/bundled-kit` 及版本 0.2.4。CLI 与独立 `index.mjs` 的值、来源均为 `/opt/demo`、`shared:user`。发行、自构建和引导测试通过。
- [统一取值](../../docs/records/decisions/261224-unify-plugin-settings.md)和[字段共用](../../docs/records/decisions/261224-share-settings-by-field.md)已核对，维护入口见[项目验证](../../docs/testing/projects.md#核对插件设置)。
