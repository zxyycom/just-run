# 哪些小插件需要调整职责？

状态：已收束 · 2026-12-27

## 为什么保留 Contracts 和 Distribution？

判断依据是[另一个项目单独使用入口](../decisions/261226-verify-independence-per-entry.md)时要准备什么、实际加载什么，以及移走源码后制品能否使用。函数数量回答不了这些问题。

- [Capabilities](../../../plugins/capabilities/README.md) 需要判断普通对象和拼接错误路径。这两个函数由 [Contracts](../../../plugins/contracts/README.md) 提供。源码使用者仍要准备两个包，但从 `@just-run/contracts/values` 导入后，移去动作模型也能匹配。
- [Distribution](../../../plugins/distribution/README.md) 有些模块只转导 Build 的函数。[随版工具](../../architecture/assembly.md)按清单所在目录定位模块，转导让构建动作在这里可用。只需要普通构建的项目可以直接用 Build。

同样，Time、Metrics、审阅工具和开发探针各有独立用途。即使只提供一个函数，也要[说明怎么用](../decisions/261227-describe-every-core-plugin.md)。是否再公开为动作或命令，取决于调用方需要哪种入口。

## 结论与去向

保留能单独使用的入口，集中维护重复的判断，让调用方处理各自的差异。

| Change | 区分职责的例子 |
| --- | --- |
| `complete-core-plugin-guides` | [核心插件说明检查](../../development/documentation.md#核对核心插件说明)覆盖嵌套库和原生客户端。Schema 与 Remote 有清单和 README，直接从 Node 使用。 |
| `separate-value-and-action-contracts` | 比较能力声明只加载值工具；检查模块导出和校验动作输入各有入口。 |
| `unify-local-input-discovery` | [Remote](../../../plugins/service/remote/README.md) 和 [Inputs](../../../plugins/inputs/README.md) 都按最近调用的槽位识别附件，前者拒绝本地输入，后者[获准后交接](../decisions/261218-separate-submission-from-input-transfer.md)。 |
| `scope-file-and-package-rules` | pnpm 直接用 [Paths](../../../plugins/paths/README.md) 验包名；工作区和服务共用路径锁，各自决定遇到竞争怎么办。 |
| `isolate-event-service-adapters` | [Events](../../../plugins/events/README.md) 在本地取样，Service 客户端负责发送管理请求。 |
| `verify-assembly-entry-dependencies` | 单独查询用 Manager，普通构建用 Build。默认组合用 Launcher 分派命令，用 Distribution 提供随版构建动作。 |
| `maintain-one-media-python-adapter` | 四个工具[共用一份实现](../decisions/261227-keep-media-adapters-local.md)，各自随源码、插件包和独立命令携带 Python 单次入口。 |
