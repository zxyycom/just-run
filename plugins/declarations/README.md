# 查询项目声明

已知 `jr.yaml` 的绝对路径时，用本插件查[清单](../../docs/composition/manifest.md)中的公开入口、文档和引用。只有依赖别名或要切换版本时，先用[项目查询](../manager/docs/query.md)选定来源。

## 选择源码入口

已知清单路径 `file`，按需要的结果选择 `@just-run/declarations` 的子路径：

| 目的 | 子路径 | 函数 |
| --- | --- | --- |
| 只读动作声明，无需命令插件 | `/manifest` | `readActions(file)` |
| 列本层公开入口，按公开名判重、解析命令挂载 | `/discovery` | `entrySummaries(file, raw?, kind?, version?, find?)` |
| 取得完整入口，包括动作契约 | `/discovery` | `listEntries(file)` |

`entrySummaries` 返回清单路径 `file`、项目版本 `projectVersion` 和摘要数组 `entries`。每项含 `kind`、`name`、`provider`、`version` 和 `description`。
动作省略版本时沿用项目版本。描述和样本由动作自己声明。列摘要不解析动作契约。

- 已有解析后、未展开的清单对象时传 `raw`。要限制入口种类，传 `kind` 为 `action` 或 `cli`。
- `version` 用于给本层的直接依赖[临时选版](../manager/docs/query.md#选择查询范围)。已选好提供方时，传它的清单路径和原文即可，不把选版传给下一层。
- 同一次查询还要浏览本层的直接依赖时，可传入同一份清单的 [`find = browseSource(file)`](../sources/README.md#只浏览入口或查一个详情)，复用本轮读取的锁。

确保 Declarations 自己能解析所需的可选依赖。`/discovery` 和列出公开入口的 `describe` 需要 `@just-run/cli`。
校验设置声明需要 `@just-run/settings/schema`，从类型声明生成契约需要 TypeScript。

使用完整发行版的[随版动作](../README.md#组合随版工具动作)时，直接按交付目录绑定即可。

## 从项目概况查到一次调用的输入

在使用方的 `plugins` 中把本目录的 `jr.yaml` 绑定为 `query`。把下例的 `file` 换成目标清单的绝对路径，保存为 `describe.yaml`，在使用方目录运行 `global-jr run describe.yaml`：

```yaml
run:
  $query.describe:
    file: /work/reader/jr.yaml
```

1. 从首项的 `result` 读取项目身份、默认入口、公开入口摘要 `entries` 和[阅读入口](#阅读入口) `documentation`。要查用到哪些本地文件或包，改调 [`references`](#引用查询的范围)。
2. 从 `entries` 选一个 `name`，把 `$query.describe` 换成 `$query.entry`，在 `file` 旁加上 `name`。
   用 `kind: action` 或 `kind: cli` 区分同名入口；多个匹配项返回数组。查[命令树](../../docs/composition/commands.md#组合已有命令)的子命令时，另传字符串数组 `path`。
3. 再次运行，检查返回的[调用样本](../../docs/composition/manifest.md#编写入口示例)和[动作字段](../actions/docs/contracts.md#动作字段)。例如查本插件自己的清单，指定 `name: describe` 和 `kind: action`，会看到 `readOnly: true`，输入要求提供 `file`。

`entries` 和 `entry` 只看目标项目显式公开的命令和动作。只有 `plugins` 的项目返回空列表；要查依赖的入口，传提供方的清单路径和原公开名。

`describe` 先展开整份清单，未用定义的引用错误也会报告。`entry` 只查选中的入口，查动作时才解析它的契约。只想浏览而不展开整份清单，用 [Manager 的 `show`](../manager/docs/query.md#选择查询范围) 或上面的 `entrySummaries`。

## 阅读入口

| 要读什么 | 从哪里取 |
| --- | --- |
| 插件首页 | `describe` 结果中的 `documentation` |
| 动作、脚本或命令节点自己的用法 | `entry` 结果中的 `docs`。省略表示该入口未声明链接，可另查插件首页 |
| 多个插件的首页 | 给 `documentation` 动作传清单绝对路径数组 `files`，按输入顺序取结果，不展开命令树 |

入口链接按声明方定位，命令挂载或改名也一样。
例如动作声明 `docs: ./docs/usage.md#统计字数`，本版[交付为 `guide.md`](../build/docs/resources.md#让入口跟随交付路径)，则 `docs.entry` 指向本机的 `guide.md`，`docs.link` 在路径后加上 `#统计字数`。

`documentation` 和 `docs` 使用相同的阅读状态：

| `status` | 使用方式 |
| --- | --- |
| `available` | 用 `entry` 的本机绝对路径读文件；有章节时可用 `link` 跳转。查询不核对正文标题 |
| `unavailable` | 项目未提供说明、交付时未包含入口，或源码、包、独立制品的入口不可读 |
| `unknown` | 信息不足，例如只浏览发行源、旧制品缺少映射，或生成内容没有可确认的来源 |

定位不执行业务模块、设置请求或资源生成器。源码和普通包按[清单中的链接](../../docs/composition/manifest.md#指向完整用法)查找，插件首页默认为清单同目录的 `README.md`。有交付映射时按本版实际路径查，不猜同名文件。

已安装的发行版按清单绝对路径核对同目录的发行锁，查询进程可使用不同的 `JR_HOME`。映射的资料须是缓存内的普通文件，且摘要与锁一致。路径越界、映射无效、校验或清单读取失败时，整个请求报错。

## 引用查询的范围

`references` 只接受清单绝对路径 `file`，只读展开所需的清单和数据片段，不加载目标业务模块，也不执行资源生成器。

```yaml
run:
  $query.references:
    file: /work/reader/jr.yaml
```

返回数组，每条记录说明一个使用位置：

| 字段 | 含义 |
| --- | --- |
| `field` | 展开后清单中的 JSON Pointer。转引链上的多个文件可对应同一字段。同一文件用于多个字段时分别列出 |
| `path` | 按清单语义定位的绝对路径或包名。模块路径不带 `#导出名` |
| `kind` | `module` 模块、`manifest` 依赖清单、`resource` 资源或带目录的原生程序、`data` 数据文件（含请求和 Schema）、`package` 包绑定 |
| `phase` | `dev` 作者请求和标记 `dev: true` 的绑定；`build` 构建入口、类型声明和资源准备；其余为 `runtime`。开发绑定仍可在运行时调用，标记只影响默认交付选择 |

外置片段按生效字段追踪，包括转引它的中间文件，不把未使用的定义或被替换的值计入结果。具名项目及其源名、远程发行地址、命令挂载、通过 PATH 查找的程序名和普通参数不当作本地路径。内联 Schema 和示例里的路径样数据也不算文件。

查询不判断目录边界或目标文件是否存在，不递归枚举资源目录，也不分析模块导入、请求内容、资源映射内容或依赖项目。
