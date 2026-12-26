# Proposal

让 `show` 先列出公开入口，点查时再读动作契约。

## Why

[读取对照](../../docs/records/investigations/261226-manifest-field-loss.md#列表何时读取动作契约)显示，源码列表会加载契约，按锁查询还会提前读一遍制品。一个详情文件缺失就可能阻断整个列表。

## Outcome

列表保持既有公开名、来源、版本、顺序和冲突诊断。只有详情所需的文件缺失时仍能浏览，点查受影响的动作才报错。

## Scope

### Intended Change

为 Manager 的本层、全局和直接依赖列表分开选源、入口定位、摘要与详情。支持动作、命令和混合列表，向搜索提供同一套入口定位。

### Resulting Impacts

核对锁定依赖、临时选版和挂载。保留发行源查询、独立制品点查以及构建、安装、示例验证和实际调用的原有检查。
直接依赖详情和批量文档定位若要返回已安装的说明路径，须核对目标资料。未声明映射的旧发行版仍返回未知。

## Success Criteria

- 有效输入的摘要逐项相同，包括动作自有版本、说明回退、同名不同种类和挂载名。
- 列表不取动作契约字段，不打开仅供契约使用的文件。直接路径和片段引用都适用，点查只解析目标需要的声明。
- 选源、挂载和名称冲突仍报错。私有绑定不出现在列表，查询不加载业务实现。

## Affected Owners

[Manager](../../plugins/manager/discovery.ts)、[Sources](../../plugins/sources/source.ts)、[Declarations](../../plugins/declarations/discovery.ts)、[Actions](../../plugins/actions/declarations.ts)和[管理查询说明](../../plugins/manager/docs/query.md)。
