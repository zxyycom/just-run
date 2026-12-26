# JR 重构前的能力与隔离基线

2026-12-26 · JR `ed9736dba8921c8e3571492abe2e65a80842fc64` · 调度内核 `6f8563cd53da43f5ab193ee4f9d0d49d553cfeb1`。
以下是旧版观察，不是新接口的验收结果。改造时用[相同任务](composition-cases.md)对照输入、结果和失败位置，另记新用法。

## 能力清单

用 `git ls-tree -r --name-only ed9736d` 枚举所有 `jr.yaml`，逐个用 `@just-run/project` 的 `readProjectDefinition` 展开。
只计 `actions`、`cli` 的顶层键，不含子命令、别名转导或默认动作简写。

| 范围（各行互斥） | 清单 / 动作 / 命令 | 按任务复查 |
| --- | --- | --- |
| [根项目](../../../jr.yaml) | 1 / 0 / 2 | 最近项目与全局环境、转发、另有 10 条作者命令 |
| [基础插件和客户端](../../../plugins/README.md)，不含下列子组 | 23 / 53 / 22 | 解析、声明、命令、输入和设置；本地与托管、数据交接和恢复；安装、构建、交付 |
| [扩展](../../../plugins/README.md#可选项目)，不含示例 | 14 / 49 / 8 | 开发工具、监测、媒体、存储和业务通道，包括不在默认开发清单的项目 |
| [测量](../../../docs/development/performance.md) | 5 / 7 / 0 | 启动、执行、Runtime、服务和原生进程 |
| 插件内示例 | 3 / 2 / 2 | CLI 笔记、System One 离线和 review 组合 |
| [根示例](../../../examples/README.md) | 10 / 13 / 1 | 跨项目复用、批次、服务、触发及外部工具 |
| [随版 Skill](../../../skills/just-run/jr.yaml) | 1 / 0 / 1 | 离线读取与版本对应 |
| 合计 | 57 / 124 / 36 | 其中 18 份省略 `exports`，6 份同时声明了绑定 |

另查 `plugins/` 下 38 份受管 `package.json`。26 份共声明 101 个 Node 导出键，含条件导出和资源，不等于 101 个可执行函数。
无 JR 动作的库也在范围内。服务与触发另见 [Monitor](../../../examples/monitor/jr.yaml) 和 [System Monitor](../../../plugins/extensions/system-monitor/jr.yaml)，不计入命令数。

## 拆开后哪些操作会失败

从[已恢复的副本](#整仓复跑)另取 `plugins/` 内 45 份清单及各自源码，各放入不同的空目录，嵌套项目单列。不提供仓库根依赖、原有相邻目录、全局 JR 或内核。

保留各包已恢复的第三方依赖，把包链接按原目标指向拆开的副本。用不跟随目录链接的 `find` 和 `realpath -e` 核对 185 条链接均在隔离树内。
这是调用试验，手工重定位不能证明制品或安装器已自足。

每轮启动新 Node 进程，避免模块缓存。把内核放回 Execution 副本要求的相对位置时，单独留出 `execution/runtime.ts`，最后再补回该文件。

| 最小调用 | 缺内核 | 有内核，缺执行运行时 | 两者都有 |
| --- | --- | --- | --- |
| `@just-run/dsl` 展开 `{defs:{label:"hello"}, name:"$/defs/label"}` | 缺 `resources.ts` | `{name:"hello"}` | 同左 |
| `@just-run/declarations` 的 `entry` 查 CLI 笔记的 `count` 动作 | 缺 `resources.ts` | 缺 `execution/runtime.ts` | 名称为 `count` |
| `@just-run/cli/tree` 的 `runCommand` 解析 `count <text>`，回调直调笔记函数 | `5` | `5` | `5` |

复跑前两项时，将 `DSL`、`DECLARATIONS` 设为各自副本的包根，`BOOK` 设为 CLI 所附笔记示例的清单绝对路径。分别运行：

```sh
(cd "$DSL" && node --input-type=module -e '
  import {expandManifest} from "@just-run/dsl";
  console.log(expandManifest({defs:{label:"hello"}, name:"$/defs/label"}))')
(cd "$DECLARATIONS" && node --input-type=module -e '
  import {entry} from "@just-run/declarations";
  console.log((await entry({file:process.argv[1], name:"count", kind:"action"})).name)' "$BOOK")
```

两者都有时，用 `@just-run/project/load` 的 `listProject` 逐个列举，41/45 成功。只在副本重定位下列显式引用后为 45/45：

- [Settings](../../../plugins/settings/jr.yaml) 的管理命令指向 Manager 的 `settings.yaml`。
- [启动测量](../../../plugins/launcher/benchmarks/jr.yaml) 的 `probes` 指向开发探针。
- System One 的 [offline](../../../plugins/extensions/system-one/examples/offline/jr.yaml) 和 [review](../../../plugins/extensions/system-one/examples/review/jr.yaml) 指向 System One；后者还显式引用前者的通道模块。

这些是需要按场景准备的前提，不是四个一律要删的依赖。列出入口不证明实际调用、构建或资源完整。

## 公开与调用的对照

按[本地项目](../../../docs/projects/create.md#本地项目)给笔记项目取别名 `book`，只改消费方的导出。输入为 `"  Notes  "`。
三种情况下，显式按 `--alias book` 查询 `count` 均命中，消费方请求 `$book.count` 均返回 `5`。

| 消费方 | `plugin list --project .` | `jr book.notes count …` | `jr notes count …` |
| --- | --- | --- | --- |
| 省略 `exports` | 6 项 | 5 | 找不到命令 |
| `exports: {}` | 空 | 找不到命令 | 找不到命令 |
| `exports: {cli: {notes: book#cli/notes}}` | 只有 `notes` | 找不到命令 | 5 |

旧版 `global-jr project run` 选择全局环境，给它传 `--project .` 返回退出码 2，不能代替显式选择本地依赖。

迁移时检查 6 份带绑定又省略导出的清单：`examples/` 下的 decision、media、service、service/reader、video-size/editor 和 System One 的 offline。
还要复核[书目工具示例](../../../examples/README.md#把新写的一步留给别人)与测试临时生成的多层项目。

**已正常、需要保留**：在同一项目把命令签名从 `count <text>` 改成 `count <text`。命令查询指出无效参数，`documentation` 两次都找到同一 README，
把该入口交给文档审阅得到的不可达列表均为空。未测试自定义阅读入口字段。

## 整仓复跑

Linux x64（WSL2），Node 26.8.2、Bun 1.4.4、pnpm 11.9.0。分别用 `git archive` 导出上述两份修订到独占临时目录，内核放入 `vendor/scheduler-core/`。

使用临时 HOME、JR_HOME 和空的全局环境，工具从 PATH 提供。pnpm 从本地缓存离线按锁恢复；整仓 641 条链接的实际目标均在副本内。

```bash
bun run setup:dev
bun run setup:plugin extensions/magpie extensions/mihomo extensions/system-one
bun run just-run check
node tests/projects/capabilities.integration.ts --plugin extensions/magpie --plugin extensions/mihomo --plugin extensions/system-one
node tests/projects/capabilities.integration.ts count transform package
node --test tests/projects/{project,runtime-boundary}.test.ts tests/installation/package-project.test.ts tests/distribution/build-composition.test.ts
```

- 源码检查指向临时副本。只读扫描通过 55 个项目、246 个入口（含转导）。扫描不含随版 Skill 和需要外部制品的 [mdpeek](../../../examples/mdpeek/README.md)。单独枚举 57 份清单时，只有 mdpeek 报未安装。
- 笔记示例、替换回调、脱离作者目录的插件包与独立命令通过。四个测试文件 19/19 通过，含旧版隐式导出预期；迁移时不照搬这部分断言。
- 按[两轮构建](../../../docs/development/build.md#保留第二轮制品)，先 `bun run build <第一轮目录>`，再在根项目用第一轮全局入口构建第二轮。各轮分别在同一笔记副本构建，单独复制生成的命令后，计数和格式化均得到 `5`、`NOTES`。自构建仍使用 JR 源码和作者请求。

未验证所有导出的业务调用、真实服务、现场升级、原单恢复或 Windows。后续各阶段用[四类检查](../design.md#四类检查)记录实际覆盖，不用入口总数代替。
