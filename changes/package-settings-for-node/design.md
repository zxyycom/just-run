# Design

随完整 JR 交付 Settings 命令和普通 Node 包，项目显式依赖，按锁恢复。

## Context

[根清单](../../jr.yaml)已挂载 `settings` 命令，[随版资源](../../scripts/resources.ts)已提供可直接复制的 `plugins/settings/index.mjs`。此前缺少能由项目声明和锁定的普通 Node 包，六个插件需要生成各自的副本。

## Goals / Non-Goals

为五个媒体插件和对象存储移除 Settings 专用的桥接模块、资源生成与多余依赖。保留插件自己的素材、运行依赖和业务入口。设置合并规则、命令发现和提供方授权不变。远端发布另行授权。

## Decisions

### Intended Change

- [资源构建入口](../../scripts/resources.ts)已将 JR 版本写入随版的 `events` 和 `time` 清单。按[随版交付决策](../../docs/records/decisions/261224-deliver-settings-as-node-package.md)，将同一版本写入 Settings 包的 `package.json`。
- 用[包构建脚本](../../scripts/pack-settings.ts)从同一实现生成可直接复制的单文件和带类型、声明 `ajv` 和 `yaml` 依赖的普通 Node 包。
- 业务代码显式导入 `@just-run/settings`。安装时为声明了该依赖的项目提供可按锁恢复的本地包来源；查询和运行时不隐式安装。升级 JR 不改写使用方的锁。
- 清单引用 `./options.json#/settings`，业务代码导入同一文件，沿用现有 Schema、模板与校验。用包名推导标识的清单也须与 Node 使用相同的提供方标识。
- 沿用[插件包和独立命令的分工](../../docs/records/decisions/261218-preserve-composition-in-plugin-packages.md)。先用真实消费方检验；有普通依赖也能复现的构建缺口时，再单独评估通用改动。

### Resulting Impacts

- 用两个不同的 JR 版本构建，核对随附的 Settings 包版本各自与 JR 一致。升级 JR 并移走旧版安装目录后，保留依赖制品的旧项目仍能按原锁恢复。
- 从干净的 JR 安装开始验证：管理命令直接可用；安装依赖 Settings 的插件无需用户手写 pnpm 覆盖。移走原 JR 安装目录，确认独立 Node 应用仍能运行。
- 更新六个插件的依赖和锁文件。仅移除业务本身不用的库，例如仍读取 YAML 请求的插件继续直接声明 `yaml`。
- 从干净目录安装、改挂插件包，比较 CLI 和无 CLI 的 Node 所得的值与来源。确认共用路径、专属覆盖、撤销和命名配置仍生效。
- 从源码和安装包构建独立命令，移走作者目录与依赖树后执行。检查业务资源完整且不再附带多余的 `settings-runtime.ts`。对象存储另验默认客户端能取值、全参数入口无需加载 Settings。

## Risks / Trade-offs

JR 安装目录不在任意项目的 Node 模块查找路径中。不能将裸导入绑定到当前全局 JR 的位置。管理命令和项目锁定的包可能来自不同版本，需验证兼容的声明在两端解释一致，缺少锁定版本时明确报错。

## Open Questions

远端依赖的选版留给 pnpm。若将来需要从远端间接发现随版包，再评估如何在不覆盖用户来源的前提下处理。

## Implementation Observations

Linux x86_64、Node 26.8.2、Bun 1.4.4、pnpm 11.9.0。以单文件为包入口会使二次构建无法静态收集依赖，改由[普通包](../../scripts/pack-settings.ts)显式声明运行库。构建两版 JR 得到同版的 Settings。六个消费插件分别打包后可安装、改挂并独立构建。移走原 JR 后已安装项目仍可按锁恢复。

[随版包专项](../../tests/installation/bundled-packages.integration.ts)用其他包名验证真实构建入口、已有用户映射、双版本、共享工作区和安装失败回滚。项目保存匹配版本的压缩包和精确覆盖；升级 JR 不改项目锁。在未安装依赖的项目直接接入本地插件，项目自身和插件都能加载精确版本。随版来源取自启动制品的公开描述，另用[固定组合专项](../../tests/distribution/build-composition.integration.ts)复验独立工具不依赖完整 JR 的目录。

[包消费测试](../../tests/integrations/settings-package.test.ts)用同一调用方验证声明类型、实际取值和再构建。移开作者目录，独立命令仍返回质量 67、来源 `user`。在隔离副本把普通包改用单文件内联模式时，直接导入仍成功，但下游构建无法静态收集依赖。
