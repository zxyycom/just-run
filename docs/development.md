# 开发与验证 Just Run

## 从本仓运行

准备 Node.js 24.18+ 和 pnpm。首次获取源码时一并取回调度内核：

```powershell
git clone --recurse-submodules https://github.com/zxyycom/just-run.git
cd just-run
```

已有检出或切换版本后，在仓库根运行 `git submodule update --init --recursive`。在根目录恢复依赖并查看帮助：

```powershell
pnpm install --frozen-lockfile
node src/cli.ts --help
```

从源码运行时，用以下方式把文档中的 `jr` 替换为 `node <仓库根>/src/cli.ts`。在仓库根的 PowerShell 会话中定义一次，切换目录后仍可用：

```powershell
$jrEntry = (Resolve-Path ./src/cli.ts).Path
function jr { node $jrEntry @args }
```

## 维护与复跑

用 `node src/cli.ts --help` 查命令，`pnpm run check` 检查类型。构建还需 Bun，`bun run build` 按[根清单](../jr.yaml)构建到 `dist/`。按任务选择工作流：

| 核对什么 | 从仓库根目录运行 |
| --- | --- |
| 模板、调用快照与进程内调度 | [`node workflows/local.ts`](../workflows/local.ts) · [`node workflows/scheduled.ts`](../workflows/scheduled.ts) |
| 清单、作用域、版本与选源 | [`node workflows/project.ts`](../workflows/project.ts) · [`node workflows/install.ts`](../workflows/install.ts) · [`node workflows/sources.ts`](../workflows/sources.ts) |
| 安装作者项目、迁移 CLI | [`node workflows/install-author.ts`](../workflows/install-author.ts) · [`node workflows/cli-plugin.ts`](../workflows/cli-plugin.ts) |
| 两轮自构建、发布与首装 | [`node workflows/build.ts`](../workflows/build.ts) · [`node workflows/release.ts`](../workflows/release.ts) · 先 `bun run build` 再运行 [`node workflows/bootstrap.ts dist`](../workflows/bootstrap.ts) |
| 组合运行与[独立打包](distribution.md#把固定组合打包成独立入口) | [`node workflows/composition.ts`](../workflows/composition.ts) · [`node workflows/build-composition.ts`](../workflows/build-composition.ts) |
| 回调与外部工具 | [`node workflows/declarations.ts`](../workflows/declarations.ts) · [mdpeek 对照](../examples/mdpeek/README.md) · [Decision 查询](../examples/decision/README.md) |
| Generate 安装与离线交付 | [`node workflows/generate-project.ts`](../workflows/generate-project.ts)（需要 Bun） · [上传与生成回环示例](../examples/generate/README.md) |
| 服务回执与中断恢复 | [`node workflows/service.ts`](../workflows/service.ts) · [`node workflows/project-host.ts`](../workflows/project-host.ts)（需要 Bun） |

设计取舍与复核依据见[候选决策与选型调查](records.md)。
