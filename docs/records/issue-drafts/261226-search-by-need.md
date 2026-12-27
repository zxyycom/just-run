# 不知道入口名时，怎样按需求找到工具？

状态：已收束 · 2026-12-27

## 有哪些摘要答不了的问题？

[PR #19](https://github.com/zxyycom/just-run/pull/19) 的画室场景：只有 12 张参考图和 4K 的要求，还没有提示词。
两个提供方都借用同一个绘图动作。A 在 2K 下最多接 14 张，4K 下只接 6 张；B 在 4K 下能接 14 张。

先找能接 12 张的画室，再从中找能做 4K 的，会误选 A。只有把两个条件放回同一组声明，才能选出 B。
使用方还需要修正某个别名的上限，并分别查阅多个候选的示例和说明。

## 为什么从声明查起？

- **先找得到入口**。[媒体项目](../../../examples/media/jr.yaml)只绑定直接依赖，本层没有导出。只过滤本层 `show` 的摘要，找不到 `$image.duplicates`。
  [查询目录](../../../plugins/manager/docs/query.md#选择查询范围)决定可用的绑定，关键词才描述要找什么。
- **区分用途和参数**。作者可以用同一份类型[生成帮助和动作契约](../../../plugins/actions/docs/contracts.md#从声明生成帮助和校验规则)。
  两家画室都接受参数 `4k`，却有不同的业务上限。即使只想排除明显的契约冲突，也要先读每个候选的 Schema，还要猜测业务条件对应哪个参数。
- **声明要能交付**。[字段调查](../investigations/261226-manifest-field-loss.md)发现，构建和读锁都可能丢数据。
  把字段挪到动作内又会触发独立调用的整表检查。问题在于谁消费或重写了对象，不能靠统一放置位置解决。

在 Linux、Node 26.8.2 下对照 [PR 的插件](https://github.com/zxyycom/just-run/tree/fbd03f9ca82f290a9c97de50db7a603d3082655c/plugins/capabilities)和 JR `fc0d5c8`：
声明最多 6 张，查询和预览都要求 6 张。外置契约上限为 4 时，声明匹配命中，预览拒绝；改为 6 时，两者都通过。
这个差异说明匹配可以先回答“谁声称支持”，实际输入留到调用时核对。

## 结论与去向

JR 主线用普通 [`run` 动作](../../../plugins/dsl/docs/requests.md#单次调用)提供搜索。组合方[按项目约定取值](../decisions/261225-locate-plugin-inputs-by-convention.md)，
搜索[按合并后的声明匹配](../decisions/261226-search-declarations-without-schemas.md)。同版工具绑定两次，只把第一个别名的上限从 6 改为 4，查 5 张应只命中第二个。
搜索不读取候选动作的 Schema；查实际输入、示例与本版文档时，再按候选身份逐项查询。

已有声明的调用方还需要单独判断候选。[能力匹配与项目搜索分开](../decisions/261227-match-capabilities-apart-from-discovery.md)后，
可以直接把两家画室的声明分别交给 Capabilities，得到与搜索相同的逐组判断。

从[搜索示例](../../../plugins/manager/docs/search.md#试一次搜索)开始使用。下表保留实施时的 Change 名称，便于从 Git 历史追溯各项验收记录。

| 要解决的问题 | Change |
| --- | --- |
| 发行与按锁恢复如何[保留字段](../decisions/261226-preserve-manifest-fields-by-default.md)？ | `preserve-release-manifest-fields` |
| 随版工具如何保留提供方的说明和数据？ | `preserve-bundled-plugin-fields` |
| 改依赖引用时如何保留用户配置？ | `edit-plugin-bindings-in-place` |
| 什么时候取原值，什么时候展开引用？ | `scope-manifest-expansion` |
| 哪个插件有权拒绝输入？ | `validate-consumed-plugin-inputs` |
| 怎样在读取详情前列出可见入口？ | `discover-entries-on-demand` |
| 怎样叠加条件、区分未知并继续查阅多个候选？ | `search-effective-capabilities` |
| 已有声明时，怎样跳过项目发现直接判断候选？ | `extract-capability-matching` |
