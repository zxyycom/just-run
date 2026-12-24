# Design

通过实际安装的 JR 向第二个项目提供可显式绑定的同版工具动作。

## Context

[资源准备脚本](../../scripts/resources.ts)已有服务客户端、Events 和 Time 的动作交付路径，也为 Settings 提供[随版 Node 包](../../docs/records/decisions/261224-deliver-settings-as-node-package.md)。构建和项目管理有源码入口，但基线脚本未用同一路径交付这两个可组合的项目。

## Goals / Non-Goals

首轮交付 `compose-project-management-actions` 和 `unify-artifact-builds` 确定的动作。工具跟随 JR 版本，沿用[显式来源](../../docs/records/decisions/261217-select-command-environments-explicitly.md)。无需为每个内部模块发布 npm 包，也不替项目自动启用托管动作。

## Decisions

### Intended Change

1. 优先验证能否复用随版动作项目，提供可发现的清单、模块、契约及配套资源。若构建工具依赖特定的文件布局，先验证搬移和资源定位，再确定具体形式。
2. 普通 `run` 从显式绑定工具的项目取动作；只在作者命令使用的绑定放在 `devPlugins`。用一个独立工具项目操作另一个业务项目，避免把构建器打进自身或业务制品。
3. 以“插件包路径 → 接入指定项目 → 查询实际入口”为联合验收。另用隔离的全局环境验证同版 `link`、`unlink` 和 `setup` 可绑定。操作目标和授权边界沿用项目管理动作的契约。

### Resulting Impacts

在[完整构建](../../tests/distribution/build.integration.ts)和[首装](../../tests/distribution/bootstrap.integration.ts)基础上，对照发行源与单文件安装结果。移走原始路径，放入同名不同实现作对照，检查实际取用的版本、文件与副作用。记录制品体积和依赖重复情况，在[内置能力导航](../../plugins/README.md#内置能力)提供可从安装根复跑的例子。

## Risks / Trade-offs

端到端构建可能依赖 Bun、pnpm 或 tar；随版提供动作不等于替作者安装工具。复制工具时也可能重复打入 JR 或丢失静态资源，须检查实物而非只列名称。

## Open Questions

无。

## Implementation Observations

两个提供方各有与 JR 同版的清单，公共模块以自身位置定位安装版启动器，内含独立构建所需的运行时。安装路径和发起请求的项目路径相互独立。完整 JR 与工具模块都需要构建代码，两个提供方共享一份模块，独立 JR 入口仍可单独复制。
