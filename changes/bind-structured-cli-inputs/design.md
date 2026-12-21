# Design

在现有字段绑定处评估增加文档类型，让动作同时收到完整清单与独立的调用选项。

## Context

[命令树](../../plugins/cli/tree.ts)的 `input: file` 负责整个动作输入，配合 `inputFields` 足以处理顶层选项覆盖。[字段绑定](../../plugins/cli/input-fields.ts)中的 `file` 交付路径，`text` 交付字符串。需要保留嵌套数据时，动作还缺少直接接收解析结果的方式。

## Goals / Non-Goals

由插件声明文档字段，调用者显式选择来源。保留整份文档、路径、文本和原样参数的现有语义。对象存储的当前文件与指定版本清单仍是两类操作，命令分工由插件维护。

## Decisions

### Intended Change

候选声明（待评估，尚未实现）：

```yaml
"inspect <manifest> [--profile <name>]":
  call: $inspect
  inputFields: {manifest: document}
```

给定 `files.json` 为 `{"files":["a.png"],"profile":"inside"}`，预期 `jr inspect files.json --profile work` 向动作交付：

```json
{"profile":"work","manifest":{"files":["a.png"],"profile":"inside"}}
```

复用[命令输入读取](../../plugins/cli/file-input.ts)的格式、大小上限、路径基准和标准输入占用规则。只解析显式声明的参数，解析阶段将内容视为数据。动作绑定沿用现有 Schema、槽位和回调规则。

### Resulting Impacts

- 帮助区分路径、文本和文档；查询帮助时无需读取输入。
- 用 JSON、等价 YAML 和标准输入 `-` 验证上例，检查内外层同名值都保留。无效文档、超限或重复占用标准输入应在动作执行前报错。
- 在源码入口和独立构建产物上对照结果与错误，回归整份输入加选项、路径、文本和未声明字段。

## Risks / Trade-offs

嵌套参数保留来源边界，选择本机配置的权限仍由插件判断。若文件内容也能指定更多本机文件，读取范围会超出调用者的显式选择。首版优先评估仅从命令行直接接收文档来源。

## Open Questions

- 结合解析器和动作 Schema，首版接受任意 JSON 值，还是限于对象和数组？
- 位置参数和单值选项是否都需要支持？是否允许与整份 `input: file` 并用？
