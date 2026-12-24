# Proposal

让 Settings 作为默认插件随 JR 交付，同时供插件和独立 Node 应用显式导入。

## Why

五个媒体插件和对象存储都要在交付时生成 Settings 副本。即使业务只需要一个 Python 路径，作者仍要了解解析器如何构建、需要哪些库。直接导入仓库里的源码，又不能保证安装包脱离作者目录后可用。

## Outcome

完整 JR 自带设置管理命令和可安装的 `@just-run/settings` 包。作者显式导入，清单和业务代码共用一份声明。使用方安装插件包即可改名挂载，无需另找 Settings 的发布源。独立命令无需另装 Settings，Node 应用运行时无需 CLI。六个插件都能删除专为复制 Settings 而维护的代码。

## Scope

### Intended Change

按 JR 版本生成可安装的普通包及类型，给项目提供可锁定的本地来源。将六个消费插件改为从包导入。

### Resulting Impacts

保留独立命令、直接复制的单文件和对象存储全参数入口。包的普通运行依赖由 pnpm 交付。

## Success Criteria

- 干净目录中的 Node 可不装 JR CLI 导入包，命令和 Node 读取同一份声明。
- 安装普通插件无需手填来源覆盖；移走原 JR 后可按已有锁和本地制品恢复。
- 六个插件无需复制设置实现；独立命令脱离作者目录仍能运行。

## Affected Owners

[设置插件](../../plugins/settings/README.md)、[制品准备](../../scripts/resources.ts)、[依赖安装](../../docs/installation/dependencies.md)及消费插件。
