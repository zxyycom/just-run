# Tasks

先核对交付边界，再实现并从调用项目验收。

## Readiness

- [x] 0.1 核对随版动作清单、资源准备、启动模块和安装目录布局。

## Implementation

- [x] 1.1 随版准备两个工具项目的可组合动作和匹配版本，提供脱离源码仓的绑定示例。

## Verification

- [x] 2.1 用隔离安装版从另一个项目改名绑定，制包、接入、查询并核对失败中止。
- [x] 2.2 验证未绑定时不能借用、安装不修改用户环境、链接可独立使用和路径预览不写入。检查实际资源与体积。
- [x] 2.3 复核相关回归检查与长期决策，记录验证条件、证据和未覆盖范围。

## Evidence

Linux x86_64，Node 26.8.2、Bun 1.4.4、pnpm 11.9.0。隔离用户目录与 `JR_HOME`，使用本地依赖。`bun run gate --all` 12/12 通过，七文件 `node --test` 专项 65/65 通过，`bun run decision check` 通过。未验证 Windows 或真实双机。

- `bun run build <临时目录>` 后，以该目录运行 `node tests/distribution/bootstrap.integration.ts`、`tool-actions.integration.ts`、`project-delivery.integration.ts`。安装版两个提供方与 JR 同版，改名绑定后能制包、接入和查询；前一步失败时后继调用零次，未绑定项目不能借用实现。
- `node tests/distribution/root-manifest.integration.ts` 在移走临时源码并搬移制品后调用工具。另用临时入口发起链接，移走入口及请求项目后链接仍能启动。启用本身不建链接，预览不写临时 profile。绑定资源取自提供方。
- 从[随版构建动作](../../plugins/README.md#组合随版工具动作)生成单文件 JR 安装包，用 Node 绝对路径、空 PATH 安装到临时目录，核对工具模块逐字节相同且管理帮助可用。共享模块 1,101,099 字节，JR 入口 1,232,286 字节。两次构建的入口中 Settings 类型文件枚举顺序不同，未要求整版逐字节复现。
- 安装与升级仅在同机隔离目录验证，未向发行源发布，也未接入真实用户环境。
