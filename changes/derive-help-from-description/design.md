# Design

按读者需要信息的时机迁移内容，分别核对搜索、详情、命令帮助和离线文档。

## Context

在 `2872c02` 的 JR 自有清单和示例中，20 份 YAML 有 86 处 `help`，其中 77 处在同一对象上也写了 `description`。本次工作树复核：根、核心、Skill 和示例 11 份 31 处，扩展 9 份 55 处。均为展开前计数，例如 [Local](../../plugins/local/jr.yaml) 的预览和执行共用一段说明。

沿用工作树已有的 System Monitor `examples/`、Pick Board [拼版专题](../../plugins/extensions/pick-board/docs/boards.md)及对应资源、包文件和引用变更。它们是迁移前提，不重新搬移，也不以源码可读代替交付验证。

## Goals / Non-Goals

从搜索到调用前都能辨认同一入口。保持命令签名和执行行为；不为发现模块库新增动作，不从 Schema 推导搜索条件，不改第三方声明要求。[自描述讨论](../../docs/records/issue-drafts/261227-describe-plugins-and-entries.md)中的选源、归组、继承边界及链接解析由另两项 Change 落实。

## Decisions

### Intended Change

- 按[候选各自说明](../../docs/records/decisions/261227-separate-plugin-and-entry-descriptions.md)逐项分流。只写过 `help` 的节点补用途；不靠插件摘要补入口。Local 两个命令都提示加载受信模块，预览说明不调用业务函数；设置写入说明作用层与凭据引用，System One 区分离线检查和可能计费的发送。操作步骤、重试和结果解读归同版正文。
- 复用 [CLI 命令树](../../plugins/cli/tree.ts)已有的用法、选项和示例渲染。可调用节点保留参数对象，原样转发用 `args`，纯分组用文本指路。不要把旧帮助里的 `{cli}`、`{name}` 搬入普通描述。分组与默认签名同级时只写一次相同用途；旧补充文字继续按模板展示。
- [systemSeries](../../plugins/extensions/system-monitor/jr.yaml) 描述写明只读采样 1–60 秒、直接返回数据表，按[单组直写](../../docs/records/decisions/261227-group-alternative-capabilities.md)声明 `capabilities: {durationSeconds: {max: 60}}`，`docs` 指向[绘图章节](../../plugins/extensions/system-monitor/docs/integration.md#用只读短序列绘图)。上限匹配不替代整数、下限等输入校验。
- Pick Board 的 `board` 动作指向拼版专题，CLI 的 `command` 动作可直达[回调示例](../../plugins/cli/docs/inputs.md#把解析结果交给回调)。仅在真实契约支持且能帮助选择时标条件，其余保留缺省。

### Resulting Impacts

| 对照场景 | 迁移后应观察到的结果 |
| --- | --- |
| [核心插件清单](../../docs/development/documentation.md#核对核心插件说明)逐个作为本层或直接依赖 | 分别以名称和描述独有片段查插件，核对实际提供方；含嵌套 Remote 和无公开入口的 Paths（`jr-paths`、`文件指纹`），不假定根项目绑定了全部插件 |
| 搜索并点查 `systemSeries` | 60 秒命中、61 秒不命中；详情保留 3 秒样本，不借快照的 `{gpu: false}`。绘图章节可达，正文可查 GPU 最多 256 行、`dropped` 和 `health.quality` |
| 将[笔记命令](../../examples/command-tree/jr.yaml)改名并改挂子命令 | `--help` 给参数对象，`--help=cli` 给当前路径和正确引号；用途只出现一次，无残留模板，不调用业务函数 |
| 只持有 JR 输出目录或独立插件包 | 不依赖源码即可从随版入口找到说明和样本；插件专题与相对资源在各自包内可达 |
| 读取旧清单、制品和[类型生成的动作](../../plugins/actions/docs/contracts.md#从声明生成帮助和校验规则) | 详情保留旧 `help`、签名和参数说明；区别于作者写法，不删读取字段或兼容夹具 |

## Risks / Trade-offs

批量删除会丢失共用声明里的前提，整段搬入描述又会淹没搜索结果。扫描键名只用于定位，不改业务对象中的同名字段。按展开后的入口核对风险和样本；不为生成帮助额外读取文档、加载业务实现或执行样本。

## Open Questions

无

## Implementation Observations

- 20 份 YAML 的 86 处手写 `help` 已迁移，旧输入与类型生成信息仍可读。按 [AI-Ready Docs](../../.agents/skills/ai-ready-docs/SKILL.md)、[Test Design](../../.agents/skills/test-design/SKILL.md) 和[编码规范](../../docs/development/coding-style.md)审阅。用法与决策已交接，讨论稿保留三项 Change 名称。
- Linux x86_64，Node 24.18.0、Bun 1.4.4、pnpm 11.9.0。`bun run gate --all --plugin extensions/magpie --plugin extensions/system-one` 14 项通过。28 个核心插件按名称、描述核对 56 次；`node tests/projects/capabilities.integration.ts` 加两项扩展检查 60 个项目、161 个入口，另跑 `count transform package` 通过。
- `node tests/distribution/build.integration.ts`、`bun run build` 和安装版 `tool-actions.integration.ts` 通过。隔离制品核对双入口、随版 Skill、Local 提示和模块库发现。实际打包 System Monitor 和 Pick Board 后核对示例、章节、60/61 秒边界；服务端清单分页 100/101 边界成立，随版客户端仍只交付所选动作。
- 未使用真实服务、真实账户或采样发送，未验证其他平台。
