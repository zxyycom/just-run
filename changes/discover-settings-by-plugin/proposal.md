# Proposal

让 Settings 按插件而非命令发现设置。

## Why

只导出动作的图片插件需要共用 Python，却要额外写一条 CLI 命令，用户才能通过 Settings 管理它。增加第二条命令后，同一个插件又会在列表里出现两次。

## Outcome

用户可以通过稳定标识管理只提供动作的插件，也可以沿用已有命令挂载名。同一插件增删或改挂命令后，设置列表仍只有一份声明，共用字段和专属值保持一致。

## Scope

### Intended Change

按所选项目或全局环境中的插件声明发现设置，支持稳定标识和明确的挂载名。

### Resulting Impacts

同一声明按来源去重。来源冲突时避免误写；枚举不加载业务代码。

## Success Criteria

- 仅导出动作的插件可列出、生成模板并管理设置，增减命令不改变声明数量。
- 来源冲突不会误写；点查不依赖无关 Schema。共用字段只来自可见声明。

## Affected Owners

[设置插件](../../plugins/settings/README.md)、[项目测试](../../docs/testing/projects.md)与插件发现决策。
