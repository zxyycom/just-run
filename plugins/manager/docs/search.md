# 按需求找工具

用 `search` 按关键词或[能力条件](#声明和查询同一组条件)查本地插件、公开动作和根命令。只有模块的插件也能找到。

**命中表示声明符合条件**。搜索不加载候选模块、不读取动作 Schema，也不执行示例。确认用法时再[点查详情](#逐项查契约示例和同版说明)。

## 试一次搜索

进入[示例清单](../examples/jr.yaml)所在的 `examples/` 目录。它把上一级的 Manager 绑定为 `manage`，本层没有公开入口。先用[默认的全局命令](../../launcher/README.md#确认用的是哪一份-jr)找插件：

```sh
global-jr search --in . --kind plugin
global-jr search --in . --match '{"demo":true}'
global-jr show search-demo --in . --kind plugin
```

第一条列出本层的 `search-demo` 和别名为 `manage` 的 `jr-package`。第二条只命中 `search-demo`。第三条查到它的概况，`entries` 为空数组。

再按关键词和标签找动作：

```sh
global-jr search show --in . --kind action
global-jr search --in . --kind action --match '{"examples":true}'
```

两次都只命中 `alias: manage`、`name: show`。第二次的 `groups` 显示 `detail` 组满足条件。这里匹配的是标签，不是检查动作有没有写过示例。

- **查用法**：`global-jr show show --from manage --kind action --in .` 返回 `name: manage.show` 和 `readOnly: true`。
- **在请求里搜索**：运行 `global-jr run search.yaml`。[请求](../examples/search.yaml)调用 `$manage.search`，首项回执的 `result` 与第二次搜索的候选数组相同。

### 限定范围

- `--in .` 选当前目录的项目。省略时沿用[命令环境](query.md#选择查询范围)，例如 `global-jr search` 查全局。动作和 Node 可传 `global: true`，与 `in` 互斥。
- 默认查本层和本地可解析的直接依赖。`--from manage` 只查这个别名下的提供方。私有绑定、子命令和间接依赖不单独列出。
- 用 `--kind plugin`、`--kind action` 或 `--kind cli` 限定种类。位置参数 `text` 按候选自己的名称或说明做区分大小写的子串筛选，再用 `match` 判断能力。插件的说明和能力不会补给动作或命令。
- 临时选版用 `--in . --from studio --version 2.0.0`。`--version` 须与前两项并用，按[已有锁和缓存](../../install/docs/releases.md#临时试用)选精确版本。

搜索只读本地数据。没有命中就返回 `[]`，选源、挂载或声明读取失败则报错。列表跳过缺席的可选包，点名时仍报错。要查远端，另用 `deps` 或 `show` [指定发行源](query.md#查询发行源)。

## 声明和查询同一组条件

一种用法直接写条件，例如插件根部的 `capabilities: {demo: true}`，或动作上的 `capabilities: {durationSeconds: {max: 60}}`。
单组直写时组名为 `default`。多种用法放在 `groups` 下分别取名，不要在 `groups` 旁另写条件。

在空目录中并排新建 `studio/` 和 `app/`。在 `studio/jr.yaml` 写入两种绘图用法。这里只试搜索，无需创建 `draw.mjs`：

```yaml
exports:
  actions:
    draw:
      module: ./draw.mjs
      capabilities:
        groups:
          large: {resolution: 4k, images: {max: 6}}
          small: {resolution: 2k, images: {max: 14}}
```

在 `app/jr.yaml` 给同一个项目取两个别名，便于后面[只调整其中一个](#只改一个别名)：

```yaml
plugins:
  studio: ../studio/jr.yaml
  original: ../studio/jr.yaml
```

进入 `app/`，查 `studio` 能否同时满足 12 张图和 4K。用 `--status all` 查看没命中的原因：

```sh
global-jr search --in . --from studio --kind action --match '{"images":12,"resolution":"4k"}' --status all
```

`draw` 的 `status` 为 `miss`。查看 `groups[].conditions`：`large` 超出张数上限，`small` 分辨率不符。**所有条件必须在同一组满足**。

CLI 的 `--match` 用 JSON，动作和 Node 函数直接接收对象或对象数组。上例也可写成 `match: [{images: 12}, {resolution: 4k}]`。

### 读懂匹配结果

Manager 按别名合并声明，将每个候选的具名组和条件交给 [Capabilities 匹配](../../capabilities/README.md#匹配规则)，再按 `status` 筛选。搜索时省略 `match` 表示没有条件。

| `status` 参数 | 在已选范围和关键词内返回什么 |
| --- | --- |
| `match`（默认） | 只返回命中项。没有条件时也返回未声明能力的候选 |
| `unknown` | 只返回信息不足的候选，包括有条件但没有声明的候选 |
| `all` | 返回全部候选。要看 `miss` 用这项，不能传 `--status miss` |

每项的 `status` 和 `groups` 给出判断及依据。`sources` 按合并顺序列出对应的清单路径和字段指针；直接传表时只列输入指针。

要单独复核上例的 `draw`，可[直接调用 `match`](../../capabilities/README.md#在请求中匹配)。`groups` 传 `draw` 下的生效声明，不传整张 `capabilities` 表或搜索结果的 `groups` 数组。

### 确认条件写在哪里

- 根命令也在声明中写 `capabilities`。给命令组标注时，用 `commands` 包住子命令；省略 `commands` 和 `call` 的简写组里，`capabilities` 是子命令名。
- 命令组和不带命令词的默认签名属于同一层。描述和能力分别以组的声明为准，缺省时取默认签名的对应字段。
- 插件根部的 `capabilities` 下，`actions`、`cli` 和 `from` 是配置表。条件名与结构字段同名时，用具名组，例如 `capabilities: {groups: {default: {groups: 3}}}`。
- 入口省略 `capabilities` 时才查 `capabilities.actions.<动作名>` 或 `capabilities.cli.<根命令名>`。入口写 `capabilities: {}` 表示无组。
  表中按公开名（不含参数签名）列具名组，不能借此新增公开入口。

## 只改一个别名

在 `capabilities.from.<别名>` 下用 `plugin`、`actions.<动作名>` 或 `cli.<根命令名>` 选候选，再按组名覆盖条件。
直写的单组用 `default`，如 `plugin: {default: {demo: false}}`。

在 `app/jr.yaml` 末尾加入以下内容，把 `studio` 在 4K 下的上限改为 4 张：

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

要暂时去掉一组，指定 `from` 并用 `capabilities` 传该别名的**完整能力表**。表中可写 `plugin`、`actions` 和 `cli`，本次搜索用它替代提供方和使用方两层配置。

在 `app/jr.yaml` 的 `plugins` 下[另加 `manage` 绑定](../README.md#在请求中查询依赖)。把下例保存为 `app/search.yaml`：

```yaml
run:
  $manage.search:
    in: .
    from: studio
    kind: action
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

1. 用搜索结果中的 `name` 和 `kind` 运行 `global-jr show <name> --kind <kind>`。沿用搜索的环境和临时版本，有 `alias` 时加 `--from <alias>`。
2. 从[详情](query.md#读取查询结果)读入口自己的契约、示例和 `docs`。要看插件首页，改用 `show <provider> --kind plugin`，保留其余选项，读 `documentation`。

例如在[搜索示例](#试一次搜索)目录查 `manage.show` 时，动作没有自己的链接。运行 `global-jr show jr-package --kind plugin --from manage --in .`，可读到 Manager 的 README。

在[已准备依赖](../README.md#准备源码依赖)的 Manager 源码目录，用 Node 逐项查动作示例，再批量定位插件首页：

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
  `expected` 核对清单、提供方、项目版本 `projectVersion` 和入口版本 `version`（动作可自定）。挂载命令还核对原声明方和原名。选择变化时报错，重新搜索后再查。
- `documentation` 按输入顺序返回结果。`status` 为 `available` 时打开 `entry`。清单路径和版本相同也不保证源码内容未变。
- 即使声明支持 6 张，契约也可能只允许 4 张。对受信项目[预览或提交](../../local/README.md#核对预览和运行结果)时仍按实际输入校验。
