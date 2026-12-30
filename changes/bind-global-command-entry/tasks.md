# Tasks

先固定错误对照，再沿宿主到链接的路径实施，以真实短命令的提供方和兼容性证据验收。

## Readiness

- [x] 0.1 在隔离目录按[对照一](../../docs/records/investigations/261230-reproduce-global-command-links.md)核对两个 bin 的建链与执行结果。区分普通包宿主与被链接工具的来源，确认缺少和命中本地 `exec` 两种错误。
- [x] 0.2 按[入口分工](design.md#intended-change)核对源码、普通包、单文件、动作和直接 API 的入口来源，以及自检、资源定位、旧正文认领的读取点。确认无须选版或迁移即可验证。

## Implementation

- [x] 1.1 让普通包两个 bin 显式给出同包全局入口，源码与共用单文件按自身启动协议给出入口。经 Launcher 调用上下文传递，保持实际入口、版本与命令环境独立。
- [x] 1.2 Manager 按动作提供方或当前宿主的明确声明传值。Install 保留显式固定路径，仅在新建源码或包链接时校验并写入，保留 Home、别名、来源和参数协议。发行直链及旧链接认领不依赖新校验。
- [x] 1.3 在[管理动作常规测试](../../tests/installation/management-actions.test.ts)保留低成本的入口选择、拒绝和固定路径回归；在[普通包专项](../../tests/distribution/node-project.integration.ts)复用真实双 bin，覆盖 2.1 的误分派。用修复前行为确认断言能失败。
- [x] 1.4 同步 Launcher 和 Install 的入口契约、Manager 动作用法及[装配说明](../../docs/architecture/assembly.md)。说明如何确认提供方、缺入口如何处理、旧链接不会自动迁移；更新[专项复跑说明](../../docs/testing/entrypoints.md)。

## Verification

- [x] 2.1 Linux 下在仓库外用同一普通安装包，项目外分别运行 `jr link stamp`、`global-jr link stamp`，每组用独立 Home。
  新进程直接执行返回的文件：项目外、只导出 `local` 的项目内、导出同名 `exec` 的项目内，均须退出 0 且输出 `ok global stamp`。
  让本地 `exec` 写标记并成功输出 `local exec selected`；直接用普通 `jr exec` 证明它可命中，清除标记后验短命令从未触发它。
- [x] 2.2 用[源码和包工具](../../tests/installation/manage-tools.integration.ts)覆盖别名不同于命令名、带空格参数和 `--`。切换调用者 Home，在 PATH 前放同名替身，核对工具所见工作目录、参数、帮助名和原 Home 提供方；自检仍指向各自实际入口。
- [x] 2.3 复验源码及单文件共用入口、[随版动作](../../tests/distribution/tool-actions.integration.ts)移走调用方后仍用提供方、直接 API 以自定义文件名固定宿主。仅有环境变量、相邻同名文件或普通调用路径时，缺声明仍须报错；入口缺失、不安全或全局自定义命令树时无新链接。
- [x] 2.4 用[安装回归](../../tests/installation/install.test.ts)核对发行命令不提供宿主也能直达制品，旧固定链接不自动改写，原归属证据仍成立的旧链接可撤销，同名外来文件不变。来源冲突或证据不足时遵守[归属保护](../../docs/records/decisions/261230-verify-global-install-targets.md)。复核无新增宿主探测或安装扫描。
- [x] 2.5 按[测试策略](../../docs/testing/strategy.md)核对 projects、installation、distribution 的实际选测和专项。
  分别记录源码与制品的命令、平台、退出状态、提供方、跳过项和隔离清理结果；Windows 有条件时另验 `.cmd`。
  按[项目知识维护](../../docs/records/README.md#交付前反查)复核稳定文档和决策，相关长期取舍在对应任务勾选前交接。

## 验收记录

Linux x86_64，Node 26.8.2、Bun 1.4.4、pnpm 11.9.0，交付提交 `7b51a3f`。

- 修复前普通包在缺少本地 exec 的项目中失败，在有同名命令的项目中成功误调，新增断言能捕获本地标记。
- `bun run build:node <pkg>`、`node tests/distribution/node-project.integration.ts <pkg>` 均退出 0。离线恢复 0.3.0 后，两个 bin 分别建链，切到空 Home 后六组调用均输出 `ok global stamp`，标记未重现。
- `node tests/installation/manage-tools.integration.ts` 与 `node tests/installation/environment.integration.ts` 均退出 0。验证源码和包工具在 PATH、Home 变化下仍保留原提供方、帮助名、参数和工作目录，单文件在项目内仍走全局。
- `bun run build <dist>` 和 `node tests/distribution/tool-actions.integration.ts <dist>` 均退出 0。移走调用方后仍用随版动作提供方。直接 API 固定入口、缺声明拒绝、失效旧模板回收和发行直链由常规安装测试覆盖。

`bun run gate --low-memory` 复验 12/12 通过，含 projects、installation、distribution；跳过声明文件内部检查。两项决策已对齐，`bun run decision check` 通过。独占用户目录、JR_HOME、存储副本及制品已回收。未在 Windows、真实挂载或用户环境中验收。
