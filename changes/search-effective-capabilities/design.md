# Design

Manager 负责找入口、取配置和返回候选。匹配函数只接收生效声明与条件，可先独立实现。

## Context

[搜索决策](../../docs/records/decisions/261226-search-declarations-without-schemas.md)区分用途声明与动作契约。
[现有管理查询](../../plugins/manager/README.md#在请求中查询依赖)已有环境选择、按别名点查和只读动作接入方式。

## Goals / Non-Goals

首版覆盖公开动作和根命令。关键词查名称和说明，结构化条件查能力声明。搜索不读取候选动作的内联或外置 Schema，命中表示声明符合需求。

## Decisions

### Intended Change

#### 入口与范围

在 [Manager](../../plugins/manager/index.ts) 导出 `search(input)`，在清单声明 `readOnly: true`。使用方绑定为 `manage` 时，请求写作：

```yaml
run:
  $manage.search:
    in: .
    match: {images: 12, resolution: 4k}
```

[根命令](../../jr.yaml)已挂载 `package#cli`。在 Manager 增加 `search [text]`，将 `--match` 解析为 JSON，与其他参数一起传给同一函数。

```sh
global-jr search --in . --match '{"images":12,"resolution":"4k"}'
```

- `in`、省略环境和动作参数 `global: true` 沿用 [Manager 选环境规则](../../plugins/manager/docs/query.md#选择查询范围)。默认查本层与直接依赖各自的公开入口。
- `from` 限定一个直接别名。临时选版要求 `in`、`from` 和精确 `version`。
- 一次查询枚举多个别名时复用这次读取的使用方锁。下一次查询重新选源；共享锁的读取，不共享各别名的生效配置和匹配结果。
- `kind` 选 `action` 或 `cli`。`text` 按公开名或说明的子串筛选。缺席的可选包沿用列表跳过、点名报错的规则；选源或声明读取失败直接报告。
- 按环境、直接别名、所选项目与版本、入口种类和公开名区分候选。只沿公开挂载解析声明，私有依赖和未交付入口不会因附有数据而出现。

#### 配置如何进入匹配

JR 的默认组合从提供方 `capabilities.actions` 或 `capabilities.cli` 按公开名取具名条件组。使用方在 `capabilities.from.<别名>` 下用相同结构补充或覆盖。
这是 Manager 取值的约定，其他组合可直接传入生效对象。

```yaml
capabilities:
  actions:
    draw:
      large: {resolution: 4k, images: {max: 6}}
      small: {resolution: 2k, images: {max: 14}}
```

按提供方、使用方的顺序递归合并对象，数组与标量整体替换。只改 `large.images.max` 时，`resolution` 和 `small` 保留。
调用方可用[普通请求合并](../../plugins/dsl/docs/requests.md#引用与合并)组织输入，`null` 仍是值。

也可用 `from` 指定别名，直接传该别名的完整生效表，替代上述合并结果。例如只保留小图组后，以下查询不再命中 `draw`：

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

#### 条件与结果

1. `match` 接受条件对象或对象数组，数组表示逐次追加条件，全部同时成立才满足。声明的标量按同类型等值比较，`{max: n}` 只匹配不大于 `n` 的数字。缺字段为未知；非法条件或声明指出出错位置。
2. 同组全满足为 `match`，一项冲突为 `miss`，其余为 `unknown`。入口有一组命中即命中；否则有未知组则未知，其余不匹配。无声明时，有条件为未知，无条件可按关键词命中。
3. 在范围、种类和关键词筛选后应用 `status`：默认 `match`，`unknown` 只看未知，`all` 包含三态。叠加时对原范围重算累计条件，保留各组依据。
4. 返回数组。每项在[公开摘要](../../plugins/manager/docs/query.md#读取查询结果)上补充 `alias`（仅依赖）、`projectVersion`、`status`、`groups`（各组判断依据）、`sources`（配置来源）和 `show`（点查参数）。

`show` 参数保留环境、别名、临时选版、原公开名和种类。`expected` 记录所选清单路径、提供方、项目版本和入口版本；点查发现差异时提示重新搜索。另用 `file` 返回所选清单路径。调用方按需用 `show` 取契约和所有 `examples`，
用 [`documentation({files})`](../../plugins/declarations/README.md#阅读入口) 一次定位多份同版说明，区分不可用、未知与读取失败。

### Resulting Impacts

接入前需要 `discover-entries-on-demand` 的轻量入口定位。匹配、字段含义和用法由 Manager 维护，构建与发现只提供数据。

将 `search` 加入[随版动作选择](../../scripts/tool-actions.ts)，用 `preserve-bundled-plugin-fields` 与 `preserve-release-manifest-fields` 的交付路径验收。
候选的项目或动作版本一旦变化，先报告身份变化再让调用方重新选取，不打开新版契约。按清单路径定位发行版资料沿用发现层的文档核对。

## Risks / Trade-offs

先按单个条件压缩成入口名会跨组误选；按模块路径去重会合并不同别名。另须区分动作自有版本和依赖项目版本，点查时若所选项目已变化，报告差异而非返回另一版资料。

## Open Questions

无。
