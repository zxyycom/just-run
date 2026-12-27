# 怎样从插件和动作找到能力、示例和同版文档？

状态：已收束 · 2026-12-27

[现行搜索](../../../plugins/manager/docs/search.md)匹配公开动作和根命令。像 [Paths](../../../plugins/paths/jr.yaml) 这样只有模块的插件也有名称、用途和阅读入口，怎样才能找到它？对于有多个动作的插件，怎样从命中的动作直接读到对应的用法？

## 从哪里识别插件？

[插件识别](../decisions/261227-search-local-plugins-and-entries.md)从所选环境的清单出发。全局是默认来源；`jr` 启动时从工作目录向上找到的最近项目是当前来源；`global-jr` 选全局。用 [`--in DIR`](../../../plugins/manager/docs/query.md#选择查询范围) 时，直接选该目录的 `jr.yaml`。

各入口复用 [Sources](../../../plugins/sources/README.md) 按别名定位插件及版本，再按需读取声明。例如，项目把 System Monitor 绑定为 `machine`，`deps` 列出这条依赖，`show --from machine` 列出公开入口，`search` 筛选候选。对于提供设置的插件，`settings` 也按同一来源查找设置声明。

设计目标是在本层和本地可解析的直接依赖中同查插件、公开动作和根命令。CLI、`run` 动作和 Node 函数都可限定种类，例如只找动作的 `--kind action` 和待增加的 `--kind plugin`。普通搜索只读本地数据。云端发现暂缓，可另设命令显式刷新并试查[发行源](../../../plugins/manager/docs/query.md#查询发行源)。

## 插件和入口各自写什么？

- [各自说明用途](../decisions/261227-separate-plugin-and-entry-descriptions.md)：名称标识候选，`description` 说明用途，`docs` 指向完整用法，`examples` 可以列[多个示例](../../composition/manifest.md#编写入口示例)。动作没写示例时，插件示例仍只属于插件。
- [用描述生成帮助](../decisions/261227-generate-help-from-description.md)：作者写“连续采样 1 至 60 秒，直接返回数据表”，CLI 配上用法、选项和示例。
- [就地写能力条件](../decisions/261227-group-alternative-capabilities.md)：单组直接写限制，多组显式命名。搜索只看生效声明，不读动作 Schema。

## 点查后，从哪一页开始读？

在 JR 源码根运行 `global-jr show systemSeries --kind action --in plugins/extensions/system-monitor`，能看到采样限制和一次输入。想把采样结果交给绘图工具，目前还要从插件首页另找说明。

按已确定的设计，插件、动作和命令各可声明一个 `docs` 链接。下面的动作还直接声明了采样时长上限：

```yaml
name: system-monitor
docs: ./README.md
exports:
  actions:
    systemSeries:
      module: ./actions.ts#series
      docs: ./docs/integration.md#用只读短序列绘图
      capabilities: {durationSeconds: {max: 60}}
```

上例省略插件的 `docs` 仍可读[默认首页](../../../plugins/extensions/system-monitor/README.md)。动作链接直达[用只读短序列绘图](../../../plugins/extensions/system-monitor/docs/integration.md#用只读短序列绘图)。省略动作链接时，仍能通过所属关系查插件资料。

实施时核对两个场景：

- **交付时改名**：现有[构建](../../../plugins/build/resources.ts)记录插件 README 的交付路径。若这一版将动作文档交付为 `guide.md`，点查应返回 `guide.md#用只读短序列绘图`。漏交时指出缺页，不借用另一版的文件。
- **命令也叫 `docs`**：[简写命令组](../../../plugins/cli/syntax.ts)中的 `docs` 可以是子命令名。组本身要声明文档时，用现有的 `commands` 表区分组的 `docs` 链接与 `commands.docs` 子命令。已有的同名命令仍可调用。

## 怎样只改一种用法？

`systemSeries` 只有一组条件，Manager 将它作为 `default` 组交给[匹配器](../../../plugins/capabilities/README.md#匹配规则)。画室的 `draw` 动作有两种组合，在动作下明确写出组名：

```yaml
capabilities:
  groups:
    large: {resolution: 4k, images: {max: 6}}
    small: {resolution: 2k, images: {max: 14}}
```

将同一画室绑定为 `studio` 和 `original`。使用方沿用[按别名覆盖](../../../plugins/manager/docs/search.md#只改一个别名)的写法，只改 `studio` 的 `large` 组：

```yaml
capabilities:
  from:
    studio:
      actions:
        draw:
          large: {images: {max: 4}}
```

对象按键递归合并，`large.resolution` 和整组 `small` 保留。查 4K、5 张只命中 `original`；查 2K、14 张两个别名都命中；查 4K、12 张两者都不命中，因为条件必须在同一组满足。

## 结论与去向

从提供方清单识别插件，按各自声明查用途和限制，再沿所属关系看同版资料。以只有模块的 Paths 验证能找到插件，以 `systemSeries` 验证动作链接和单组上限，以两个画室别名验证局部覆盖。

实施分三项：`discover-plugin-capabilities` 负责插件候选与就地能力声明，`locate-entry-docs` 负责读到同版资料，`derive-help-from-description` 负责迁移 JR 自有插件和示例。前两项提供查询能力，第三项用真实清单验证。当前用法见 [Manager 搜索](../../../plugins/manager/docs/search.md)。
