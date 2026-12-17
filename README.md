# Just Run

Just Run 用 `jr.yaml` 把工具的命令和动作组织成项目。命令从终端调用，动作可以写进请求。把重复的输入写成模板，给每种变化起名，就能先预览每项的参数和来源，再按项取结果。

| 要做什么 | 从哪里开始 |
| --- | --- |
| 在当前进程执行一批请求 | [本地预览和运行](#运行三镜头示例)，需要限并发时加[调度配置](#在当前进程调度) |
| 第一次使用 `jr` | [从源码试跑](#从本仓运行) · [构建并安装命令](docs/projects.md#构建并安装-jr) |
| 安装或更新工具 | [选择项目依赖或本机命令](docs/projects.md) · [查公开入口](docs/projects.md#查公开入口) · [切换版本](docs/projects.md#安装与选版) |
| 把一个函数交付为命令和动作 | [本地项目](docs/projects.md#本地项目) · [构建与发布](docs/projects.md#构建与发布) |
| 跨客户端共享额度，或退出客户端后继续执行 | [提交给托管服务](docs/hosting.md)，用提交号[查回执](docs/hosting.md#根据回执继续) |
| 在动作中调用其他工具 | [回调参数](docs/plugins.md#回调参数) · [原生命令](docs/plugins.md#原生命令) |
| 使用 Generate | [试跑命令与接入渠道](plugins/generate/README.md) · [托管生成动作](plugins/generate/README.md#托管生成) |

## 从本仓运行

调度内核是 Git 子模块。首次克隆时一并获取：

```powershell
git clone --recurse-submodules https://github.com/zxyycom/just-run.git
cd just-run
```

已有检出或切换版本后，在仓库根目录运行 `git submodule update --init --recursive`，让 `vendor/scheduler-core` 与当前提交一致。

下文命令在仓库根目录执行。使用 Node.js 24.18+ 和 pnpm 恢复依赖，构建还需 Bun。先跑一次计数，无需全局安装：

```powershell
pnpm install --frozen-lockfile
node src/cli.ts preview --config examples/local.yaml count hello
node src/cli.ts run --config examples/local.yaml count hello
```

预览中 `action` 为 `count`、`input` 为 `hello`，运行得到 `[{"id":"default","result":5}]`。`--config` 指定直接绑定模块的[本地配置](examples/local.yaml)。省略时，`preview` 和 `run` 从工作目录向上查找最近的[项目清单 `jr.yaml`](docs/projects.md#本地项目)。**预览也会加载模块**，请只用受信的配置和项目。

## 运行三镜头示例

[本地配置](examples/local.yaml)使用随仓的模拟插件，素材地址和任务号均为合成数据。

```powershell
node src/cli.ts preview --config examples/local.yaml examples/shots.yaml
```

[请求](examples/shots.yaml)在 `run` 中写一次参考图、画幅和默认时长，在 `variants` 中分别给出三个镜头的提示词。按 `id` 核对预览中的 `action` 和 `input`：`wide`、`close` 都是 5 秒，`pull-back` 是 10 秒，后者的 `sources["/duration"]` 指向 `/variants/pull-back/duration`。

预览检查绑定和输入，不调用插件的 `key` 或默认函数。确认后执行，成功时返回 `[{id, result}, …]`：

```powershell
node src/cli.ts run --config examples/local.yaml examples/shots.yaml
```

## 写请求

请求和配置都可用 JSON 或单文档 YAML 1.2，对象键须为字符串且不能重复。本仓解析器拒绝 YAML 锚点、别名和显式标签。复用请求输入可用 `$ref` 和 `$merge`。

上面的 `node src/cli.ts run --config examples/local.yaml count hello` 等价于在同一配置下运行 `run: {$count: hello}`。快捷调用只接收一个字符串；对象、数组等结构化输入写进请求文件。

| 目标 | 请求写法 |
| --- | --- |
| 单次调用 | `run` 下只写一个 `$实例名: 输入`，项名为 `default` |
| 同一动作多组输入 | 在 `run` 同级写非空对象 `variants`，每个名字对应一份输入差异。模板与差异都用对象，模板本身不执行 |
| 逐项指定动作 | 用非空数组 `tasks` 取代 `run` 和 `variants`，每项都有 `id` 和 `run` |

项名区分大小写，须非空、无首尾空白、组内唯一。动作输入里的 `id` 仍是业务参数。同组书写不规定执行顺序，也不自动共享结果。

```yaml
defs:
  text: hello
tasks:
  - id: first
    run: {$count: {$ref: '#/defs/text'}}
  - id: second
    run: {$count: 'world!'}
```

`$ref` 按文档内 JSON Pointer 取声明。`$merge` 接收非空数组，从左到右递归合并普通对象；数组、标量和调用表达式整体替换，`null` 是值。每个变体按同样的规则独立覆盖模板。`$ref` 和 `$merge` 必须各自独占一个对象。

## 在当前进程调度

在本地配置里设共享上限，在请求里限制本批用量：

```powershell
node src/cli.ts run --config examples/managed.yaml examples/batch.yaml
```

[配置](examples/managed.yaml)的 `limits` 提供两份 `cpu`，`count` 每次按 `uses` 占一份。[请求](examples/batch.yaml)在 `tasks` 同级写 `schedule.limits`，把本批限制为一份。两项依次取得名额，结果分别为 5 和 6。

- `schedule.limits` 只能使用已声明的共享额度名。上限可为零，`uses` 中每项须为正整数。本地命令不能调额，单项初始占用超过有效上限时会报错。
- `schedule.priority` 默认为 0。多批竞争时，优先派发可运行且优先级较高的项，不抢占运行项。

每次 CLI `run` 都新建运行时，额度、查重结果和故障计数互相独立。程序内跨批共享见[嵌入运行时](docs/plugins.md#嵌入运行时)；跨客户端共享用 [`submit`](docs/hosting.md)。请求中的 `scheduler` 仅供 `submit` [选择连接](docs/hosting.md#准备与连接)。

## 维护与复跑

用 `node src/cli.ts --help` 查命令，`pnpm run check` 检查类型。`bun run build` 按[根清单](jr.yaml)构建到 `dist/`。按任务选择工作流：

| 核对什么 | 从仓库根目录运行 |
| --- | --- |
| 模板、调用快照与进程内调度 | [`node workflows/local.ts`](workflows/local.ts) · [`node workflows/scheduled.ts`](workflows/scheduled.ts) |
| 清单、作用域、版本与选源 | [`node workflows/project.ts`](workflows/project.ts) · [`node workflows/install.ts`](workflows/install.ts) · [`node workflows/sources.ts`](workflows/sources.ts) |
| 两轮自构建、发布与首装 | [`node workflows/build.ts`](workflows/build.ts) · [`node workflows/release.ts`](workflows/release.ts) · 先 `bun run build` 再运行 [`node workflows/bootstrap.ts dist`](workflows/bootstrap.ts) |
| 组合运行与[独立打包](docs/projects.md#把固定组合打包成独立入口) | [`node workflows/composition.ts`](workflows/composition.ts) · [`node workflows/build-composition.ts`](workflows/build-composition.ts) |
| 回调与外部工具 | [`node workflows/declarations.ts`](workflows/declarations.ts) · [传入外部工具路径](docs/plugins.md#外部工具复跑) |
| Generate 安装与离线交付 | [`node workflows/generate-project.ts`](workflows/generate-project.ts)（需要 Bun） · [上传与生成回环示例](examples/generate/README.md) |
| 服务回执与旧单恢复 | [`node workflows/service.ts`](workflows/service.ts) · [`node workflows/project-host.ts`](workflows/project-host.ts)（需要 Bun） |

设计取舍与复核依据见[候选决策与选型调查](docs/records.md)。
