# 声明与发现：迁移与验证

在独立检出上从 JR `ed9736d`、调度内核 `6f8563c` 开始。Linux x64（WSL2），Node 26.8.2、Bun 1.4.4、pnpm 11.9.0。
用临时 HOME、JR_HOME 和离线缓存运行，未切换主线、部署或更新子模块。按[旧版观察](../../rebuild-jr-from-independent-plugins/resources/baseline.md)对照以下用法。

## 哪些调用方需要迁移

六份有绑定、无导出的清单都供项目内部使用，不为保持旧列表而补转导。

| 清单 | 原任务与处理 |
| --- | --- |
| [decision](../../../examples/decision/jr.yaml) | 项目请求调用本地原生命令 `$records`，保留绑定 |
| [media](../../../examples/media/jr.yaml) | 在组合请求中使用各工具的动作；不把五个工具再公开一遍 |
| [service](../../../examples/service/jr.yaml) | 保留服务请求和托管绑定；查询提供方时改用 `plugin info request --alias svc --project .` |
| [service/reader](../../../examples/service/reader/jr.yaml) | 用直接依赖查询原单；不新增供下游调用的入口 |
| [video-size/editor](../../../examples/video-size/editor/jr.yaml) | `video.check` 与 `video.probe` 都用于编辑项目自己的请求 |
| [System One offline](../../../plugins/extensions/system-one/examples/offline/jr.yaml) | 按别名调用默认动作，把本地合成通道作为回调传入 |

[书目工具](../../../examples/README.md#把新写的一步留给别人)可以调用 `editor.bookTitle`，自己的公开列表为空。
用 `global-jr project info editor --project .` 查询编辑器。需要让下一层调用时才显式挂载。

托管夹具的 `inner.echo` 供其他项目组合使用，由内层项目导出。只按本地锁选择实例调用方时，用 `project run --project .`。
项目、安装和构建测试均保留同名冲突和声明作用域检查。

## 读取与执行分开验收

在空目录只准备七个同级包：`contracts`、`paths`、`dsl`、`inputs`、`cli`、`project`、`declarations`。
复制源码、清单和锁。没有根依赖、笔记模块、内核、执行器或服务。在有锁的各包目录运行：

```sh
pnpm install --prod --offline --frozen-lockfile --ignore-scripts --ignore-workspace
```

按[基线调用](../../rebuild-jr-from-independent-plugins/resources/baseline.md#拆开后哪些操作会失败)运行独立 Node 进程，加 `--no-global-search-paths`。
用 `find -type l`、`realpath -e` 核对 25 条链接。加载钩子确认模块文件均在隔离目录内。

- 普通展开只加载 DSL、Contracts 和所用第三方依赖，返回 `{name:"hello"}`。
- 查声明还加载路径、项目、CLI、输入和声明包。能列举笔记动作和命令，按名查到 `count`。
- 将 `count <text>` 改成 `count <text`，命令查询报无效参数，动作查询和 README 定位仍成功。
- 导入 `@just-run/dsl/request` 或 `@just-run/project/load` 明确报缺执行包。

在另一空副本恢复开发环境。641 条链接均落在副本内，`check` 指向该副本。

```sh
bun run setup:dev
bun run setup:plugin extensions/magpie extensions/mihomo extensions/system-one
bun run just-run check
```

在 `plugins/declarations` 用全局入口构建。除 `build.json` 和 README 外得到 `project.mjs` 与 `references.mjs`。
两份输入报告均不含 JR 执行器、内核、Runtime、服务或 TypeScript 编译器。

单独复制 `project.mjs`，加载钩子仅允许这份文件与 Node 内建模块，仍可调用 `describe`、`entry` 和 `documentation`。
这不代表构建或运行整个 JR 不需要执行器。

## 用同一调用核对源码与交付

```bash
node tests/projects/capabilities.integration.ts --plugin extensions/magpie --plugin extensions/mihomo --plugin extensions/system-one
node tests/projects/capabilities.integration.ts count transform package
```

- 扫描通过 55 个项目、156 个公开入口。另从 `ed9736d` 恢复旧源码，按项目、种类和名称对照。原 246 项中减少的 90 项全部来自上表六个项目，依次为 1、26、25、23、2、13。
- 旧版无导出的编辑器列表非空；改后按别名调用得到 5，只有挂载后才能按挂载名跨层调用。改用本地插件包并移走作者目录，命令帮助、回调、计数和 README 仍可用。
- 先 `bun run build <第一轮>`，再用第一轮全局入口在根项目构建第二轮。两轮 `check` 均成功，仍使用 JR 源码和作者请求。
  各轮从同一笔记源码构建，单独移出命令后计数和格式化分别得到 `5`、`NOTES`。

## 回归范围

```sh
bun run gate --all --plugin extensions/magpie --plugin extensions/mihomo --plugin extensions/system-one
```

通过 14 项检查：类型、文档链接、9 个常规领域和 3 个独立扩展。首次联调在加载器切换中出现导出缺失，接口接好后重跑全量通过。
完成下方独立复核并同步回工作区后，去掉 `--all`，保留三个 `--plugin` 选项再次运行。仍选中 14 项，全部通过，无跳过或不可用项。

下列 Bash 命令从 JR 根目录逐个运行。第二轮制品目录用 `$out` 表示。所有专项通过，使用临时用户目录、项目、锁和本地回环服务。

```bash
for case in projects/structured-cli installation/{environment,manage-tools} \
  distribution/{build,build-composition,artifact-build,artifact-version,release,declarations,descriptions,package-policy} \
  hosting/instances service/{entrypoints,service-client,events,embed-runtime}; do
  node "tests/$case.integration.ts" || break
done
for case in bootstrap tool-actions service-delivery; do
  node "tests/distribution/$case.integration.ts" "$out" || break
done
node tests/distribution/fixed-admission.integration.ts "$out/just-run.min.mjs"
node tests/integrations/native.integration.ts .agents/skills/decision-records/bin/decision-records
```

- 初装后按本地依赖别名临时选第二版，脚本、动作和查询命中同版，默认选择及锁不变；选错目标、身份冲突和缺件不回退。
- 设置发现保留直接来源和公开挂载；全局工具仍按原名选择。随版服务可在切换回调后跨项目续查原结果。另查六个示例的公开列表均为空，实测 `svc.request` 查询、视频宽度预览及 System One 离线合成请求。
- 未测试 Windows、正式发行附件、真实环境原单切换、外部模型或媒体处理。未以临时安装结果推断现场已生效。

## 独立复核发现的回归

冻结实现交给未参与开发的审阅者，另外发现三处常规门禁未覆盖的差异。修复后，用源码和第二轮 JR 各复跑一遍：

| 对照 | 修复前 | 修复后 |
| --- | --- | --- |
| 从父目录指定使用方，按 `cli.projectDir ?? cli.cwd` 读同名文件 | 源码读项目，独立制品读父目录 | 两者都读项目，`cwd` 仍是父目录；制品需用本版 JR 重建 |
| 使用方要求 `runtime: 9.9.9`，按直接别名执行 | 运行了业务函数 | 执行前拒绝；模块未加载 |
| 公开命令引用 `$book.count`，列表指定 `book@9.0.0` 或 `book@^1.0.0` | 返回成功 | 分别报告未安装或需要精确版本；`book@1.0.0` 成功 |

专项见[结构化命令](../../../tests/projects/structured-cli.integration.ts)、[依赖命令](../../../tests/projects/dependency-command.test.ts)和[选版](../../../tests/projects/versions.test.ts)。
随版 Skill 修改期间，一次自构建检测出内嵌文字与工作区不一致。停笔后重新构建两轮并复核通过。
