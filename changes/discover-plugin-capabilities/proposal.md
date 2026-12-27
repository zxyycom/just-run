# Proposal

本计划让使用者在选定的本地环境中一次找到插件、公开动作和根命令，再逐项查同版详情。

## Why

[现有搜索](../../plugins/manager/docs/search.md)从公开入口出发，漏掉只有模块的 [Paths](../../plugins/paths/jr.yaml)。入口还会沿用插件的描述和示例，导致按用途误选，或把快照输入当成连续采样的样本。

## Outcome

CLI、普通 `run` 动作和 Node 函数按同一环境、名称或描述、能力条件及可选种类返回候选。每项说明谁提供、哪些条件满足，并能查回所选版本的自身资料。

## Scope

### Intended Change

- Manager 复用 Sources 选源，在本层和可本地解析的直接依赖中默认同查 `plugin`、`action`、`cli`，支持限定别名和种类。
- 按候选自身声明匹配和展示；支持就地单组、显式多组、原入口具名组表和按别名调整。给插件也提供可直接传给 `show` 的点查参数。

### Resulting Impacts

调整入口摘要、详情和命令挂载中的插件字段回退，核对发行投影与依赖旧结果的测试、示例和说明。与 `locate-entry-docs` 交接同版资料定位，与 `derive-help-from-description` 交接命令说明；不在此迁移文档链接或帮助，不扩展远端搜索、安装或执行。

## Success Criteria

- 查“文件指纹”能找到 `jr-paths`，即使 `show --from paths` 仍是空列表。三端默认结果及分种类结果一致；没有命中返回空数组，不换环境、不联网。
- 插件独有的描述、样本和能力不出现在入口上。显式同名动作和命令可分别命中、点查；别名或选版变化不会静默查到另一份资料。
- 单组上限、双别名多组覆盖和整表替换能按实际来源复核；条件不跨组，缺少声明与明确冲突可区分。搜索不读取候选动作 Schema、不加载实现、不运行示例。

## Affected Owners

[Manager](../../plugins/manager/README.md) 负责查询和终端接口；[Sources](../../plugins/sources/README.md) 负责定位及元数据；[Declarations](../../plugins/declarations/README.md) 负责公开投影；[Capabilities](../../plugins/capabilities/README.md) 负责判断。联查 CLI、DSL、构建与发行、[清单约定](../../docs/composition/manifest.md)及 `tests/installation`、`tests/projects`、`tests/distribution`。
