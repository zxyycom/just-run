# Proposal

本计划对应 [#21](https://github.com/zxyycom/just-run/issues/21)：让同一对受管入口在离线时也能按项目启动 JR，并解释选择依据。

## Why

[项目安装的 JR](../../docs/composition/tools.md#使用项目安装的-jr)已有两个可直接调用的入口。
从子目录输入 `jr` 时，终端命中的却可能一直是同一版全局制品。
[现有启动器](../../plugins/launcher/README.md)只能在这版 JR 内选择命令环境。
更换 `JR_HOME` 或给插件传 `--version` 都不能改变这次运行的宿主。

## Outcome

从不同项目的子目录调用同一个受管 `jr`，锁定的项目使用指定制品，只有范围的项目使用本机最高匹配版，未指定的项目跟随默认版。
用户可以先查明依据，再核对实际运行的 JR；项目选择失败时，仍能用受管 `global-jr` 绕开项目。

## Scope

### Intended Change

- 从最近 JR 项目取得直接 `just-run` 要求。由 [pnpm 插件](../../plugins/pnpm/README.md)公开区分缺失、无锁、有效锁和异常的只读事实，受管入口据此选版。
- 用 pnpm 隔离准备受信安装。先解释候选加入前后的差异，确认后才纳入自动选版。按次可分别指定版本、Home 和工作目录，开发和临时用法只展开这些参数。
- 按入口制备稳定的 `jr`、`global-jr` 和独立管理入口。向 `switch-global-jr-safely`（[#22](../../docs/records/decisions/261230-switch-global-jr-by-affected-state.md)）提供安装身份、入口和只读选择；永久切换、迁移、协调与回退由它负责。

### Resulting Impacts

显式入口和共享服务保留原宿主来源。选中宿主仍负责命令查找、操作对象和 `runtime` 检查，不向 `jr.lock` 增加宿主字段。
新建短命令显式选择跟随默认时才接入稳定全局入口；固定链接和发行直链保持原归属。同步首装、按次调用、排障和旧入口识别说明。

## Success Criteria

固定受信安装为 `0.2.0`、`0.2.7`、`0.3.0`、`0.4.0`，默认先指向 `0.4.0`。以下是验收数据，不要求这些版本已发行。

| 子目录所属项目 | 给定条件 | 受管 `jr` 实际启动 |
| --- | --- | --- |
| A | 范围允许两版 0.2，锁定 0.2.0 | 0.2.0 |
| B | 与 A 共用工作区锁，自己的条目锁定 0.3.0 | 0.3.0 |
| C | 独立项目直接依赖 `just-run: 0.2.x`，无锁文件 | 0.2.7 |
| D | 无宿主要求，或在项目外 | 0.4.0 |

- 在可选集合不变时，替换默认值只有 D 跟随。准备 0.2.8 不影响任何项目，确认纳入集合后只有 C 改选。A 放宽声明并由 pnpm 同步锁且保留原解析，或只更新插件锁，仍命中同一制品。固定版本换 Home 只改变全局环境。
- 只读解释与实际入口、版本和来源可独立核对。启动选版和解释均不联网、不调用 pnpm、不改声明、锁、安装或默认值；解释不执行项目代码。
- 锁冲突、缺件、无匹配、歧义或校验失败均在交给项目之前非零退出，指出原因和恢复途径。坏项目中全局自检仍可用。
- 一次调用只分派一次。显式入口不被改选，兼容调用成功，选中路径的 `runtime` 冲突在模块初始化前失败，未选冲突不阻断兼容路径。
- 移开管理写入依赖仍能解释和分派；默认版或全局命令树损坏仍能从管理入口核查。与直调同一制品对照，说明进程、目录深度、可选安装数和共享锁大小带来的开销。

## Affected Owners

- [pnpm](../../plugins/pnpm/README.md)与[项目定位](../../plugins/manager/target.ts)：直接依赖与锁的公开只读入口、最近项目和全局根排除。
- [Launcher](../../plugins/launcher/README.md)、[宿主上下文](../../plugins/sources/release.ts)、[管理入口](../../plugins/manager/index.ts)和[安装与链接](../../plugins/install/docs/commands.md)：分派、自检、兼容及全局入口来源。
- [普通包制备](../../scripts/prepare-node-project.ts)、[入口依赖](../../docs/architecture/dependencies.md)和[构建](../../docs/development/build.md)：分别核对受管入口与目标宿主的依赖和制品。
- [实例启动](../../plugins/service/instances.ts)、[组合用法](../../docs/composition/tools.md)和[专项复跑](../../docs/testing/entrypoints.md)：保持共享宿主边界，补齐使用与验收路径。
