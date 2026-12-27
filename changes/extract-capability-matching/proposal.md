# Proposal

将能力匹配交付为主线插件，保留 Manager 的项目搜索。

## Why

已有候选声明的调用方只想判断一组需求。当前匹配实现是 Manager 的内部文件，公开的搜索动作还要求选择项目和入口。

## Outcome

另一个项目可以直接提交声明和条件，用 Node 或普通请求取得三态判断及依据。原有搜索调用方继续用同一条命令或动作。

## Scope

### Intended Change

由 Capabilities 解释生效声明并比较条件，Manager 取值、合并、调用匹配并选出要返回的候选。

### Resulting Impacts

随完整 JR 交付可单独复制的动作、示例和说明；更新源码依赖、开发环境、选测、文档和验证。

## Success Criteria

- 只有声明和条件就能得到与搜索一致的判断，匹配包无需 Manager、项目发现或候选 Schema。
- 原有搜索的别名隔离、三态筛选、诊断和点查参数保持一致。一次搜索只整理一次条件。
- 从仓库外直接消费源码包和交付目录，能运行示例、核对结果。

## Affected Owners

Capabilities、[Manager](../../plugins/manager/README.md)、[随版资源](../../scripts/resources.ts)、[开发与测试](../../docs/testing/strategy.md)。
