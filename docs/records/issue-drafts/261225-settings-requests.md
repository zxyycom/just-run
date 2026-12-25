# JR 请求返回一份设置时，哪些计算可以跳过？

状态：已收束 · 更新：2026-12-25

## 起因

图片工具只想读取 `quality`，另一个请求需要启动解释器才能找到 `python`。维护者要求前者能独立完成，即使后者很慢或尚未返回。只在整份设置都已显式给定时跳过计算，解决不了这个问题。

## 思路怎么变了

起初考虑在普通设置文件中识别动作表达式。维护者选择[让全局项目中的 JR 请求返回设置对象](../decisions/261225-produce-settings-with-global-jr-requests.md)。例如，假设全局已绑定策略插件，下面的组合就能取得它返回的 `{"quality":85,"format":"webp"}`：

```yaml
provides: [quality, format]
run:
  $policy.image: {mode: balanced}
```

这是[单次组合](../../plugins/binding.md#项目入口)的返回语义。原先调用方用 `resolve()` 读取整份设置。若直接把所有取值请求加进这条路径，读一个字段也要等全部请求结束。

维护者提出在执行前用输出 Schema 判断哪些请求可能贡献所需字段。固定返回 `quality: 85` 和根据设备计算质量的动作可以有完全相同的整数契约。需要另外表达的是[首次取值还是逐次取值](../decisions/261225-select-settings-by-demand.md)，而非让用户设计缓存。

并发读同一来源时，复用尚未完成的计算会让先启动的慢请求阻塞其他调用。维护者选择让各次读取独立计算。这样可能多算一次，但后续只需复用已成功返回的值，无需协调不同调用之间的等待顺序。

## 结论与去向

请求用 `provides` 列出可能生成的字段，复用消费插件的声明。这样在动作加载前就能排除无关请求，也不用根据返回类型猜测重取频率。字段选择和 `first`、`each` 的例子见[用 JR 请求生成默认值](../../../plugins/settings/requests.md)。

需要稍后接收业务输入的动作走[按消费方授权的默认回调](../decisions/261225-authorize-default-callbacks-by-consumer.md)。以 [System One](../../../plugins/system-one/README.md#选择默认通道) 为例，设置可以选发送通道，但读取设置本身不发送材料。
