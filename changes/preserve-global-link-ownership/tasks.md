# Tasks

先固定误写和残留两组现场，再修正目标选择与撤销，最后从公开入口验收并交接。

## Readiness

- [x] 0.1 按[移除对照](../../docs/records/investigations/261230-reproduce-global-command-links.md)隔离用户目录与 `JR_HOME`。先记录可运行的 `stamp`、声明、锁和链接原文；另建只缺绑定的夹具，让恢复测试不依赖误写继续存在。
- [x] 0.2 核对 Manager 到 Install 的项目和全局调用、最早副作用、旧模板与发行归属证据。对照已有[管理动作](../../tests/installation/management-actions.test.ts)和[安装用例](../../tests/installation/install.test.ts)，确定需要补的公开 Node 路径与失败场景。

## Implementation

- [x] 1.1 在 Install 统一校验五种依赖操作的意图和实际根目录，让声明、同根锁、包操作及链接协调使用同一判断。拒绝误目标时给出正确入口，保留全局专用操作限制。
- [x] 1.2 依设计中的归属表核对当前及旧格式链接。让点名撤销和全局变更共用判断，限制到受影响项；删除前重验，证据不足时保留文件并给出恢复步骤。
- [x] 1.3 将链接变更接入声明、锁及包操作的原有失败恢复路径。区分已恢复和仍有差异，保留外部写入和恢复材料。
- [x] 1.4 更新 Install 的 Node 用法、移除和旧链接恢复说明，核对 Manager 与组合文档的入口。按[知识维护约定](../../docs/records/README.md#交付前反查)交接实际取舍及迁移方可依赖的行为。

## Verification

- [x] 2.1 从公开 `@just-run/install` 分别传路径和 `{ consumerManifest }`，用有效参数覆盖五种依赖操作。
  对照 CLI `--in` 和动作 `in`，核对全局原路径、目录别名均因目标冲突被拒；另验 Node 同根异名清单共用已填充的锁、全局尚无清单时 `add`。
  确认构建和包操作未启动，声明、锁、模块、缓存、链接不变。独立项目可新增和移除同名依赖，全局命令仍输出 `ok global stamp`。
- [x] 2.2 在缺绑定现场核对执行失败、撤销失败并提示恢复、文件原样保留；恢复同一源码绑定，不重建链接即再次输出 `ok global stamp`。
  分别用 `global-jr remove stamp` 和省略清单的 Node 调用验证绑定与链接一起清除；另验 `unlink` 后绑定仍可用、无关项不变。
- [x] 2.3 移走源码目录、取消包命令导出，另备旧版完整脚本，确认失效但可认领的链接可撤。复验[发行源迁址](../../tests/installation/sources.test.ts)后全局移除只清目标锁项和链接。保留标记改正文、同别名换源、同名外来文件和目录或文件链接均不删不盖；重绑后也要重验。
- [x] 2.4 在撤销后模拟保存失败，逐字节核对声明、锁和原链接。
  另设两组：撤销重验前换成字节和权限相同但身份不同的文件，必须拒绝撤销并保留新文件；回滚前占用原路径，必须保留外来文件并指出未恢复项。
  补验新链接写入中途失败可重试、缺绑定时不同来源不能借同名接入接管原链接。目录身份对照区分真实挂载与模拟。
- [x] 2.5 按[安装与交付专项](../../docs/testing/entrypoints.md#安装和交付专项)补验 CLI 和包工具，核对增加无关项时的扫描范围。记录实际命令、平台、输入、退出状态、跳过项，区分源码、制品和部署证据。

## 验收记录

Linux x86_64，Node 26.8.2、Bun 1.4.4、pnpm 11.9.0，交付提交 `7b51a3f`。

- 在旧实现复现显式清单误写和链接残留。修复后 CLI、动作和 Node 均拒绝全局目标和目录别名。单独移除声明后，执行、点名撤销和异源同名接入均失败；重接原目录后输出 `ok global stamp`，全局移除清理绑定和链接。
- `node --test tests/installation/global-link-ownership.test.ts` 17 项通过，无跳过。包括模拟目录身份、同根异名锁、旧格式、同字节替换、半写失败重试和写锁失败恢复。外来文件保留，恢复受阻时能核对备份。身份复查与删除不是原子操作。
- `node tests/installation/pnpm.integration.ts` 9 项通过，无跳过。分别用 Node 运行 `tests/installation/` 下的 `manage-tools.integration.ts`、`install-author.integration.ts`、`environment.integration.ts`，均退出 0。覆盖包工具换版、冻结恢复、作者目录重装和 CLI 移除。
- 临时 Node 探针在 bin 中增加 80 个无关文件，点名 unlink 未列目录或读取无关文件，全局 remove 列目录一次。发行源迁址由常规安装测试覆盖。Settings 夹具按省略清单的全局接口安装，原业务断言 6 项通过。

`bun run gate --low-memory` 复验 12/12 通过，含 projects、installation、distribution；跳过声明文件内部检查。两项决策已对齐，`bun run decision check` 通过。独占用户目录、JR_HOME、存储副本及制品已回收。未在 Windows、真实挂载或用户环境中验收。
