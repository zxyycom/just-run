# Proposal

本计划修正新建全局短命令的入口，让源码和 pnpm 包工具在项目内也由指定的全局宿主分派。

## Why

[Linux 上的普通包对照](../../docs/records/investigations/261230-reproduce-global-command-links.md)中，JR 0.3.0 在项目外执行 `jr link stamp` 和 `global-jr link stamp` 都成功。
进入项目后，前者生成的短命令会查找本地 `exec`。项目恰好导出它时，短命令退出 0，却运行了项目代码。

## Outcome

无论从哪个普通包入口创建链接，在项目内外执行新短命令，都由链接所属 Home 的全局依赖提供命令，工具仍收到调用者的工作目录和参数。

## Scope

### Intended Change

由知道启动方式的宿主明确提供[全局分派入口](../../docs/records/decisions/261230-bind-links-to-global-dispatch.md)。管理命令、动作和直接 API 据此创建源码或包链接。无法确定入口时，在写链接前指出缺项。

### Resulting Impacts

区分本次运行的入口和留给短命令的入口。保留固定宿主、随版动作提供方、发行直链和归属可证的旧链接兼容性。
本项独立交付；不引入受管选版、不迁移旧链接、不改变安装目标或失效链接的撤销条件。

## Success Criteria

1. 从两种入口分别建链。项目外、项目缺少 `exec`、项目有成功的同名 `exec` 时，实际执行的都只能是全局工具。
2. 换调用者的 Home 或 PATH 不改链接指向；自检仍报告实际启动文件。显式指定的宿主和随版动作提供方可独立核实。
3. 缺少可用入口或全局自定义命令树阻止分派时，源码和包链接均不落盘。发行直链无需此入口；既有链接不被自动重写。

## Affected Owners

- [普通包制备](../../scripts/prepare-node-project.ts)、[源码启动](../../plugins/launcher/source.ts)、[单文件装配](../../plugins/build/composition.ts)和[随版动作](../../scripts/tool-actions.ts)：声明各自能提供的入口。
- [Launcher](../../plugins/launcher/start.ts)、[调用上下文](../../plugins/cli/invocation.ts)、[Manager](../../plugins/manager/index.ts)和[Install](../../plugins/install/install.ts)：传递入口、选择提供方和生成链接。
- [启动约定](../../plugins/launcher/README.md)、[链接用法](../../plugins/install/docs/commands.md)、[根清单装配](../../docs/architecture/assembly.md)和[验证入口](../../docs/testing/entrypoints.md)：同步契约与复验方法。
