# Capabilities：按需求查找 JR 动作

`jr cap` 读取项目和本地插件声明的 `capabilities`。已知名字或特点用 `list`，手里只有数量和规格用 `match`，维护目录时用 `check`。三个命令都不执行候选动作。

## 12 张参考图，谁能做 4K

在 JR 源码根运行 `bun run setup:plugin capabilities`，进入 [examples](examples/jr.yaml)，使用同版 JR：

```sh
jr cap list 画室 --tag 多图
jr cap match need.yaml --details
jr cap check
global-jr plugin info draw --kind action --project .
```

[需求](examples/need.yaml)也可以从标准输入传给 `jr cap match -`：

```yaml
tags: [生图]
match: {images: 12, resolution: 4k}
```

- `matches`：画室 B。这里的 `images: 12` 是张数，实际调用要按 `draw` 的契约传图片。
- `unknown`：修图没有声明这些限制。
- `excludedCount`：1。画室 A 在 4K 下最多接 6 张，14 张只适用于另一组规格。`--details` 在 `excluded` 里按组列出首个冲突字段。

## 接入项目

在本插件根运行 `global-jr pack ../capabilities.tgz`，在使用方项目运行 `global-jr add <包路径> --project .`。保留安装生成的 `plugins`，用 `global-jr project list --project .` 核对别名。假设别名为 `capabilities`，在使用方的 `jr.yaml` 合入：

```yaml
exports:
  cli:
    cap: capabilities#cli/cap
```

只在本项目使用的条目写在项目 `jr.yaml` 的 `capabilities`。跟随动作复用的条目写在提供方清单顶层的 `capabilities`。提供方可以只有一个 YAML 文件，复用已有模块。

例如，使用方在 `plugins` 加入 `studio: ./studio.yaml`。已有 `render.mjs` 和输入契约 `render.yaml` 时，在同目录创建如下 `studio.yaml`：

```yaml
exports:
  actions:
    render: {module: ./render.mjs, schema: ./render.yaml}
capabilities:
  - name: 画室 C
    action: $render
    tags: [多图]
    match: {images: {max: 8}}
```

`jr cap list 画室` 返回 `$studio.render`。使用方也可以用这个全名登记自己的条目。只有提供方声明了 `defaultAction: render`，使用方才可简写成 `$studio`。两种写法都从提供方目录核对 `render.yaml`。

目录只汇总 `plugins` 直接挂载的本地相对路径 YAML 清单，动作须直接公开。来自包、发行版或间接依赖的动作可在使用方清单里登记。

## 声明可检索的条件

`capabilities` 是列表。每项用 `name` 取名，用 `action` 指向 JR 动作。`tags` 和 `match` 可选。查询时用 `name` 按片段匹配，忽略大小写；需求里列出的标签须全部精确命中。

| 声明 | 接受的需求值 |
| --- | --- |
| `audio: false`、`resolution: [2k, 4k]` | 精确值、枚举中的任一值。数字、布尔值和字符串不互转 |
| `images: {max: 14}` | 1 到 14 的正整数 |
| `offset: {type: integer, min: -2, max: 2}` | 可含零和负数的整数 |
| `weight: {type: number, min: -0.5, max: 1}` | 有限数值，含小数 |
| `prompt: {type: string, min: 1, max: 800}` | 长度按 Unicode 码点计的字符串 |

范围含端点。单组写映射，多组写映射列表。需求的所有字段在**同一组**满足就命中；每组都有明确冲突才排除，否则列为未知。

需求文件相对调用目录解析。需求、清单和外置契约使用单份 UTF-8 YAML 1.2 或 JSON，每份最多 1 MiB。键为唯一字符串，省略 YAML 锚点、别名和自定义标签。

## 检查目录

`jr cap check [名称片段]` 对照本地动作的内联或项目内文件 Schema，逐组检查字段、类型、枚举各项和边界。目录可以比动作更窄。明确冲突时命令失败并指出条目、组和字段；缺少契约、间接引用或复杂条件等列在 `unchecked`。未写 `match` 的条目只检查动作声明。

日常匹配只比较需求和目录声明。完整输入由 JR 执行时校验。
