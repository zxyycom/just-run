# 按需求找工具

不知道入口名时，用 `search` 查公开动作和根命令。**命中表示声明符合条件**。搜索不加载候选模块、不读取动作 Schema，也不执行示例。确认参数时再[点查详情](#逐项查契约示例和同版说明)。

## 试一次搜索

使用[默认的全局命令](../../launcher/README.md#确认用的是哪一份-jr)，进入本插件的 [examples 目录](../examples/jr.yaml)。示例用 `../jr.yaml` 绑定同版 Manager，保留目录关系即可。

```sh
global-jr search show --in .
global-jr search --in . --kind action --match '{"examples":true}'
global-jr run search.yaml
```

第一条按名称或说明找入口。第二条和[请求](../examples/search.yaml)都应只命中 `alias: manage`、`name: show`，请求的候选数组在首项回执的 `result`。
这里的 `examples: true` 是使用方给“能查询示例”取的标签，不是检查每个动作是否写过示例。

### 限定范围

- 默认查本层和每个直接依赖的公开入口。即使使用方没有导出，也能查到依赖。用 `--from studio` 只查一个直接别名，按提供方公开名查，不沿私有绑定往下搜。
- `--in .` 查当前目录的项目。省略时沿用[命令环境](query.md#选择查询范围)，例如 `global-jr search` 查全局。动作和 Node 可传 `global: true`，与 `in` 互斥。
- `--kind action` 或 `--kind cli` 只查一类。位置参数 `text` 按公开名或说明的子串筛选，区分大小写；再按 `match` 判断声明。
- 临时选版用 `--in . --from studio --version 2.0.0`，三者缺一不可。按[已有锁和缓存](query.md#选择查询范围)选精确版本，不改锁。
- 缺席的可选包列表跳过，点名报错。选源、挂载或声明读取失败不会当成零命中。

## 声明和查询同一组条件

提供方在自己的 `jr.yaml` 里按公开名标注用途。例如已有动作 `draw`，在两种分辨率下能接收的图片数不同：

```yaml
capabilities:
  actions:
    draw:
      large: {resolution: 4k, images: {max: 6}}
      small: {resolution: 2k, images: {max: 14}}
```

根命令用 `capabilities.cli`，写根命令名，不写参数签名。只给已经公开的入口匹配声明；给私有或未交付的名字加数据不会新增入口。

在使用方目录查 12 张、4K。CLI 的 `--match` 用 JSON；动作和 Node 函数直接接收对象。请求示例假设已[绑定 Manager 为 manage](../README.md#在请求中查询依赖)：

```sh
global-jr search --in . --match '{"images":12,"resolution":"4k"}' --status all
```

```yaml
run:
  $manage.search:
    in: .
    match: [{images: 12}, {resolution: 4k}]
    status: all
```

数组表示累加条件，重复的字段也要逐项满足。上例 `large` 超出张数，`small` 分辨率不符，不能跨组拼成命中。换序不改变判断。

| `status` 参数 | 返回什么 |
| --- | --- |
| `match`（默认） | 至少一组满足全部条件。没有条件时，不需要能力声明也可按关键词命中 |
| `unknown` | 没有命中组，但还有无冲突且缺信息的组；有条件而无声明也属未知 |
| `all` | 以上两类及 `miss`（所有组都有明确冲突） |

条件值是字符串、有限数字、布尔值或 `null`。声明的标量按类型和值比较，`{max: 6}` 只匹配不大于 6 的数字，不匹配字符串 `"6"`。缺字段不同于声明了 `null`。

## 只改一个别名

在使用方的 `jr.yaml` 里，用 `capabilities.from.<别名>` 补充或覆盖提供方的声明：

```yaml
capabilities:
  from:
    studio:
      actions:
        draw:
          large: {images: {max: 4}}
```

先取提供方，再递归合并使用方的对象，数组和标量整体替换。这里保留 `large.resolution` 和 `small`，不影响绑定同一项目的其他别名。删除这段覆盖即可恢复跟随提供方。

如需移除提供方的一组声明，指定 `from`，直接传该别名的**完整生效表**，替代以上两层；只保留 `small` 后，查 4K 不再命中：

```yaml
run:
  $manage.search:
    in: .
    from: studio
    match: {resolution: 4k}
    capabilities:
      actions:
        draw:
          small: {resolution: 2k, images: {max: 14}}
```

CLI 用 `--capabilities` 传同一个 JSON 对象。请求可用[引用与合并](../../dsl/docs/requests.md#引用与合并)组织对象，`null` 仍是值，不是删除标记。

## 逐项查契约、示例和同版说明

每项保留[入口摘要](query.md#读取查询结果)。`alias` 只在直接依赖上出现。`groups` 列出各组状态和每项条件的请求值、已声明值与判断；`sources` 按合并顺序列出清单路径和字段指针，直接传表时只有输入指针。

在[已准备依赖](../README.md#准备源码依赖)的 Manager 源码目录，用 Node 分别读每个候选的全部示例，再批量查说明：

```js
import { search, show } from "@just-run/manager";
import { documentation } from "@just-run/declarations";

const rows = await search({ in: "./examples", from: "manage", kind: "action", text: "search" });
for (const row of rows) {
  const detail = await show(row.show);
  console.log(detail.name, detail.examples);
}
console.log(await documentation({ files: rows.map(row => row.file) }));
```

本例应看到 `manage.search` 的示例和指向 Manager README 的 `available` 结果。

- 将 `row.show` 原样交给 `show` 或 `$manage.show`。它保留环境、别名、原公开名、种类和临时选版。
  `expected` 核对清单、提供方、项目版本 `projectVersion` 和入口版本 `version`（动作可自定）；选择变化时报错，重新搜索后再查。
- `file` 指向选中版本的清单，不冻结源码内容。按返回顺序核对[文档状态](../../declarations/README.md#阅读入口)：
  `available` 打开 `entry`，`unavailable` 表示没有可读说明，`unknown` 表示信息不足。清单读取失败会报错。
- 即使声明支持 6 张，契约也可能只允许 4 张。对受信项目[预览或提交](../../local/README.md#核对预览和运行结果)时仍按实际输入校验。
