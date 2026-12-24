# Proposal

让已声明共用的设置只需填一次，并允许单个插件改回自己的值。

## Why

现有配置按插件隔离。多个插件要用同一解释器时需要重复填写，按同名字段自动套用又会把质量等专属偏好带到不相干的插件。

## Outcome

在一个命令环境设置共用值，CLI 与独立 Node 在相同上下文得到相同结果；撤销插件覆盖恢复共用值，其他插件的设置不变。

## Scope

### Intended Change

支持字段级共用、跨层解析、共用文件和契约、管理命令、单项撤销和稳定包名推导。

### Resulting Impacts

保持原配置路径、显式标识、改挂与版本归属。模板、检查和来源解释须使用同一声明，打包和独立制品保留身份。

## Success Criteria

- 两个插件同名字段只有显式共用者参与。来源受限时跳过不可信共用层；不同权限或约束冲突要有诊断。
- 先写入再撤销，核对生效来源、注释、其他插件字段和命名配置。
- 在移走源码的包和独立 Node 模块上重复查询。

## Affected Owners

[Settings](../../plugins/settings/README.md)、[清单](../../docs/projects/manifest.md)、[交付](../../plugins/build/package.ts)与[项目测试](../../docs/testing/projects.md)。
