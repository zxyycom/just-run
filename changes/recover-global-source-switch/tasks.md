# Tasks

按 [#22](https://github.com/zxyycom/just-run/issues/22) 的原场景，先复现旧入口丢失，再分别核对换源、失败恢复和主动切回。

## Readiness

- [x] 0.1 在独立用户目录、`JR_HOME` 和本地双发行源准备同名换实现、失去导出及外来链接三组样本，复核 [#22 已完成部分](https://github.com/zxyycom/just-run/issues/22#issuecomment-8216120365)。
- [x] 0.2 核对安装入口、读写锁、归属检查与原件保留方式，确定确认失效、失败恢复和主动回退的边界。

## Implementation

- [x] 1.1 分开候选准备和只读差异预览，报告项目兼容性、影响的提供方与链接，未确认不改绑定。核对纯动作依赖的读取成本和冲突检查。
- [x] 1.2 在安装管理中统一显式换源、锁内重验、逆序撤销、冲突留证及按原身份切回；保留普通换版与来源冲突行为。
- [x] 1.3 同步安装清单、命令帮助、程序入口和换源指南，说明自举入口、短暂无链、异常中断与服务边界。

## Verification

- [x] 2.1 用有初始化标记的项目验证只读预览未执行模块。覆盖匹配、冲突、未知、移除、候选缺件、旧确认、显式项目误指全局和反向切回。
- [x] 2.2 注入撤链后、保存声明和锁时、建链中途的故障及并发替换；对照文件原文、备份和新进程命令来源，检查无关绑定与默认引用。
- [x] 2.3 运行 `bun run gate --scope installation`，按[安装专项](../../docs/testing/entrypoints.md#从安装到查询)复验制品和平台链接差异；交接未测平台、恢复限制及原 Issue 各项证据，核对[长期取舍](../../docs/records/README.md#交付前反查)。
  [定稿门禁](#门禁与边界)同时指定了两个独立插件。

## #22 结论与复验

[默认版回退](../../docs/records/decisions/261230-switch-only-default-jr.md)只恢复部署的默认选择。旧流程先 `remove` 再 `use`，第二步失败已无原命令。现在可保留 A 准备 B，核对实际直链再切换，切回另行确认。

`870b595` 接通安装逻辑、CLI、Node 和随版动作；`336dac4` 在[换源指南](../../plugins/install/docs/releases.md#更换发行源)区分别名和发行名。
`5d168d1` 在[宿主讨论稿](../../docs/records/issue-drafts/261227-identify-jr-host.md#结论与去向)区分两种切换。[换源决策](../../docs/records/decisions/261231-confirm-global-release-source-switches.md)与实现和专项结果一致，`active / aligned`，无候选。

Linux x86_64（WSL2），Node 26.8.2、Bun 1.4.4。独立用户目录与 `JR_HOME`，仅用合成本地源、隔离制品、回环或内存替身。

### 搜索与命令帮助

`48cfb56` 的 [Manager 命令](../../plugins/manager/jr.yaml)按[帮助决策](../../docs/records/decisions/261227-generate-help-from-description.md)改用 `description`，清单和内嵌声明均无独立 `help`。
`pkg` 是 JR 源码或普通包根目录，`entry` 是独立版 CLI 文件。分别查 Manager 根命令和 JR 内嵌子命令：

```sh
global-jr search 换源 --kind cli --in "$pkg" --from package
global-jr show global-jr --artifact "$entry" --path switch-source
global-jr switch-source --help
global-jr switch-source --help=cli
```

同一新版 CLI 对照两份 0.3.0 普通包：将“换源”依次换成 `查声明`、`jr.lock`、`"global-jr deps"`、`仅用于核对`，旧包均未命中，新包各命中 `switch-source`。

空白全局环境的 `search` 不列内嵌子命令。完整独立版随附的 Manager 清单只含 13 个动作，换源搜 `switchSource`。

按入口（`jr`、`global-jr`）和帮助模式分别比对，源码、完整构建和安装版的输出逐字一致。描述各出现一次，保留 5 个选项、1 个互斥组和 4 个示例，示例分别为参数对象和命令行。

源码双源对照：`global-jr switch-source engine --prepare just-run@0.4.0 --source mirror` 成功，错用 `engine@0.4.0` 找不到清单。
显式写源前后 `deps` 相同，`inspect` 可区分；仅锁有源时不能准备。

搜索的 `--in` 只选查询范围。换源预览时传 `--in` 退出 2；传 `-- --in ./app` 则按两个字面项目名核对，返回的是全局换源的确认值，项目未改。

### 源码与故障恢复

对应 `e5b5255` 的[源码回归](../../tests/installation/source-switch.test.ts)与选源、受管预览合跑，29/29 通过：

```bash
node --test --test-concurrency=1 tests/installation/{source-switch,sources,managed-plan}.test.ts
```

- **离线预览**：准备后移开两源，预览前后文件快照一致，项目和提供方均无初始化标记；另行执行能触发标记。坏锁仍报根声明冲突，缺依据报未知，匹配项单列。
- **过期与拒绝**：持安装锁仍能预览，确认被拒。改项目列表、候选或同字节换入文件后，旧确认失效。候选缺件、通过目录链接将项目指向 Home 均拒绝；外来文件阻断确认，原入口仍执行 A。
- **实际来源**：新进程运行双源 JR 样本的 `jr`、`global-jr`、`stamp`，输出和入口路径均对应 A → B → A。无关绑定及链接未变。
- **恢复**：第二次撤链、发布声明或锁、第二条新链写到一半时分别注入故障。核对声明、锁、直链原文和权限，新进程仍运行 A。并发换入锁或同内容链接时保留替换件，报告未恢复路径和备份；无完成标记的记录不能切回。
- **成本**：固定 64 项源配置，对照 `870b595`，64 个纯动作绑定读 `sources.yaml` 从 64 次降到 0。换其中一个为 CLI 绑定则读 1 次。预览和确认值相同，动作重名仍被拒绝。

### 制品与实际入口

`9f1f582`（内核 `6f8563c`），同平台。用本地自举的第二轮完整 JR 0.3.0 独立试用：以 `engine` 绑定 `printmark`，从 A 1.4.2 分别换至 B 2.0.0 和 B 1.4.2，再各自切回。

同版也能从 `exec` 和 `stamp` 直链核对到不同制品；切回后摘要复原，补回因导出消失而撤下的命令，保留主动撤链。项目始终运行 A，项目锁和无关链接不变。

同一提交另跑 `node tests/installation/install-author.integration.ts` 退出 0：同源升级、同版保护、拒绝异源 `use` 和离线恢复仍成立。

`48cfb56`（内核 `6f8563c`）重新构建并自检 JR 0.3.0。两轮自举的 CLI 和 163 项资源逐字节一致。

对第二轮目录运行 `node tests/distribution/bootstrap.integration.ts "$second"` 通过。安装副本从 `check.readme` 可到换源和恢复指南。

按[换源专项](../../docs/testing/entrypoints.md#核对全局发行别名换源)用离线 pnpm 11.9.0 复验完整构建目录 `out`、空白受管部署 `deploy` 和五份新制普通包所在的 `packages`。两项均退出 0：

```sh
node tests/distribution/tool-actions.integration.ts "$out"
node tests/distribution/managed-host.integration.ts "$deploy" "$packages"
```

- **跨入口**：随版 `$manage.switchSource` 准备并预览同版镜像，CLI 确认，`$manage.deps` 返回镜像来源与候选目录。
- **受管对照**：全局绑定 0.4.0 → 0.3.0 → 0.4.0，`default.json` 原文不变，换源和切回后受管 `global-jr check` 均命中 0.4.0 的 `global-jr.js`。

### 门禁与边界

`48cfb56` 定稿门禁：12 项通过，含安装域 23 个测试文件、两插件、完整类型和 Markdown 链接检查。仅 `relations`、`scheduling` 未选。

```sh
bun run gate --scope installation --plugin extensions/mihomo --plugin extensions/system-one
```

`9f1f582` 实跑 `bun run gate --all --plugin extensions/mihomo --plugin extensions/system-one`。
主线全域及两插件共 13 项通过，仅可选插件提示未选。

两次门禁均无失败，未逐例报告跳过数。

实测 Linux 的 shell 直链、权限和 PATH 命中；Windows 的 `.cmd` 与同名扩展冲突只核对了代码。未测 Windows、强杀或断电恢复、真实部署与服务。未发布制品。
