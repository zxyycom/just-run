# 按需求找工具

不知道入口名时，用 `search` 按关键词或[能力条件](#声明和查询同一组条件)查公开动作和根命令。**命中表示声明符合条件**。搜索不加载候选模块、不读取动作 Schema，也不执行示例。确认参数时再[点查详情](#逐项查契约示例和同版说明)。

## 试一次搜索

进入[示例清单](../examples/jr.yaml)所在的 `examples/` 目录。它把上一级的 Manager 绑定为 `manage`，给 `show` 动作标注了 `examples: true`，表示能查询示例。

用[默认的全局命令](../../launcher/README.md#确认用的是哪一份-jr)分别按关键词和标签找动作：

```sh
global-jr search show --in . --kind action
global-jr search --in . --kind action --match '{"examples":true}'
```

两次都只命中 `alias: manage`、`name: show`。第二次的 `groups` 显示 `detail` 组满足条件。这里匹配的是标签，不是检查动作有没有写过示例。

- **查用法**：`global-jr show show --from manage --kind action --in .` 返回 `name: manage.show` 和 `readOnly: true`。
- **在请求里搜索**：运行 `global-jr run search.yaml`。[请求](../examples/search.yaml)调用 `$manage.search`，首项回执的 `result` 与第二次搜索的候选数组相同。

### 限定范围

- `--in .` 选当前目录的项目。省略时沿用[命令环境](query.md#选择查询范围)，例如 `global-jr search` 查全局。动作和 Node 可传 `global: true`，与 `in` 互斥。
- 默认查本层和每个直接依赖的公开入口，即使本层没有导出。`--from manage` 只查这个别名下的提供方。私有绑定和间接依赖不单独列出。
- `--kind action` 或 `--kind cli` 只查一类。位置参数 `text` 按公开名或说明的子串筛选，区分大小写。再按 `match` 判断声明。
- 临时选版用 `--in . --from studio --version 2.0.0`。`--version` 须与前两项并用，按[已有锁和缓存](../../install/docs/releases.md#临时试用)选精确版本。

列表跳过缺席的可选包，点名时则报错。选源、挂载或声明读取失败会报错，而不是返回空数组。

## 声明和查询同一组条件

在空目录中并排新建 `studio/` 和 `app/`。在 `studio/jr.yaml` 按公开动作名声明两组用法。这里只试搜索，无需创建 `draw.mjs`：

```yaml
exports:
  actions: {draw: ./draw.mjs}
capabilities:
  actions:
    draw:
      large: {resolution: 4k, images: {max: 6}}
      small: {resolution: 2k, images: {max: 14}}
```

给根命令标注时用 `capabilities.cli`，键为根命令名，不带参数签名。只有已公开的入口能成为候选。

在 `app/jr.yaml` 给同一个项目取两个别名，便于后面[只调整其中一个](#只改一个别名)：

```yaml
plugins:
  studio: ../studio/jr.yaml
  original: ../studio/jr.yaml
```

进入 `app/`，查 `studio` 能否同时满足 12 张图和 4K。用 `--status all` 查看没命中的原因：

```sh
global-jr search --in . --from studio --match '{"images":12,"resolution":"4k"}' --status all
```

`draw` 的 `status` 为 `miss`。查看 `groups[].conditions`：`large` 超出张数上限，`small` 分辨率不符。**所有条件必须在同一组满足**。

CLI 的 `--match` 用 JSON，动作和 Node 函数直接接收对象或对象数组。上例也可写成 `match: [{images: 12}, {resolution: 4k}]`。

### 读懂匹配结果

Manager 按别名合并声明，将每个入口的具名组和条件交给 [Capabilities 匹配](../../capabilities/README.md#匹配规则)，再按 `status` 筛选。搜索时省略 `match` 表示没有条件。

| `status` 参数 | 在已选范围和关键词内返回什么 |
| --- | --- |
| `match`（默认） | 只返回命中项。没有条件时也返回未声明能力的入口 |
| `unknown` | 只返回信息不足的入口，包括有条件但没有声明的入口 |
| `all` | 返回全部候选。要看 `miss` 用这项，不能传 `--status miss` |

每项的 `status` 和 `groups` 给出判断及依据。`sources` 按合并顺序列出对应的清单路径和字段指针；直接传表时只列输入指针。

要单独复核上例的 `draw`，可[直接调用 `match`](../../capabilities/README.md#在请求中匹配)。`groups` 传 `draw` 下的生效声明，不传整张 `capabilities` 表或搜索结果的 `groups` 数组。

## 只改一个别名

在 `app/jr.yaml` 末尾加上 `capabilities.from.studio`，把 `studio` 在 4K 下的上限改为 4 张：

```yaml
capabilities:
  from:
    studio:
      actions:
        draw:
          large: {images: {max: 4}}
```

在 `app/` 查两个别名：

```sh
global-jr search --in . --match '[{"images":5},{"resolution":"4k"}]'
```

只命中 `original`。使用方的对象递归合并到提供方声明上，同名标量以使用方为准。`studio` 保留 `large.resolution` 和整组 `small`，因此只查 5 张、不限分辨率时两个别名都命中。

### 为一次查询替换整张表

要暂时去掉一组，指定 `from` 并用 `capabilities` 传该别名的**完整能力表**。表中可写 `actions` 和 `cli`，本次搜索用它替代提供方和使用方两层配置。

在 `app/jr.yaml` 的 `plugins` 下[另加 `manage` 绑定](../README.md#在请求中查询依赖)。把下例保存为 `app/search.yaml`：

```yaml
run:
  $manage.search:
    in: .
    from: studio
    match: {resolution: 4k}
    status: all
    capabilities:
      actions:
        draw:
          small: {resolution: 2k, images: {max: 14}}
```

在 `app/` 运行 `global-jr run search.yaml`。只保留 `small` 后，查 4K 得 `miss`。
若传 `capabilities: {}`，`draw` 仍可见，但因缺少声明得到 `unknown`。`null` 是条件值，不能用来删除组。

CLI 用 `--capabilities` 传对应的 JSON 对象。请求可用[引用与合并](../../dsl/docs/requests.md#引用与合并)组织对象。

## 逐项查契约、示例和同版说明

按[入口摘要](query.md#读取查询结果)用 `global-jr show <name> --kind <kind>` 点查，沿用搜索的目录和临时版本。只有直接依赖的候选带 `alias`，查它时加 `--from <alias>`。

查当前绑定的说明可用 `global-jr deps manage --in .`。临时选版时，按候选的 `file` 查[本版说明](../../declarations/README.md#阅读入口)，以免读到锁定版。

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
- `documentation` 按输入顺序返回结果。`status` 为 `available` 时打开 `entry`。清单路径和版本相同也不保证源码内容未变。
- 即使声明支持 6 张，契约也可能只允许 4 张。对受信项目[预览或提交](../../local/README.md#核对预览和运行结果)时仍按实际输入校验。
