# 实施前基线

[审计门禁](tasks.md#readiness)的复现依据：JR `b1bd655`、Windows x64、Node.js 24.20.0、pnpm 11.9.0。以下记录现有行为，改造后的通过条件见[验收任务](tasks.md#verification)。

在空目录中使用独立的 `JR_HOME`、包存储和用户目录。固定 JR 入口后再切换工作目录，参见[从源码运行](../../docs/development.md#从本仓运行)。所有包都从本地目录或压缩包取得，不执行 `setup`。

## 原生依赖行为

首个支持基线为 pnpm 11.9.0。使用两个本地同名包（1.0.0、2.0.0）离线对照。工作区根的 `pnpm-workspace.yaml` 包含 `packages: ["apps/*"]`，成员 B 先装 1.0.0。扩大版本范围前复跑下表。

| 输入 | 观察结果 |
| --- | --- |
| 分别用 `add ../source`、`link ../source` 接入目录 | 均登记 `link:`；修改源码后从使用方可读到新内容 |
| 在 1.0.0 上执行 `install --frozen-lockfile` | 声明、锁和加载版本保持原样 |
| 用 2.0.0 的本地压缩包执行 `add` 或带目标的 `install` | 声明和锁都更新，实际版本变为 2.0.0 |
| 工作区 `apps/a` 添加 2.0.0 和一个作用域目录包，再移除 2.0.0 | 根锁记录成员依赖；`apps/b` 的清单保持原样，添加后仍加载 1.0.0 |
| 把 B 的 `node_modules` 移到同一隔离目录下的备份位置，从 A 冻结安装 | 未筛选时 B 的模块目录被重建；重置试验后从根用 `--filter ./apps/a install --frozen-lockfile` 只恢复 A，根锁不变 |

各命令的选项不同：该版本的 `remove` 拒绝 `--offline` 和 `--ignore-scripts`。不能把一组选项原样传给所有操作。

## 跨项目组合

创建三个相邻目录：

- `text/`：普通 npm 库，`package.json` 写 `{"name":"@audit/text","version":"1.0.0","main":"index.mjs"}`，`index.mjs` 写 `export default s => s.trim().toUpperCase();`。执行 `pnpm pack --out ../text.tgz`。
- `stamp/`：提供方，`package.json` 写 `{"name":"stamp","version":"1.0.0","type":"module","files":["jr.yaml","act.mjs","guide.txt"]}`，执行 `pnpm add ../text.tgz --offline --ignore-scripts`。
- `app/`：使用方，`package.json` 写 `{"private":true}`。

`stamp/act.mjs`：

```js
import normalize from "@audit/text";
export const echo = ({ text }) => normalize(text);
export const route = ({ via, text }, ctx) => ctx.call(via, normalize(text));
```

`stamp/jr.yaml`（同目录的 `guide.txt` 内容为 `v1`）：

```yaml
name: stamp
version: 1.0.0
description: 文本处理
resources: [./guide.txt]
exports:
  cli:
    stamp:
      commands:
        echo <text>: $echo
  actions:
    echo: ./act.mjs#echo
    route:
      module: ./act.mjs#route
      callbacks:
        /via: {schema: {type: string}, resultSchema: {type: string}}
```

`app/offline.mjs` 导出 `export const a = s => "a:" + s;` 和 `export const b = s => "b:" + s;`。`app/jr.yaml`：

```yaml
plugins:
  lib: ../stamp/jr.yaml
  a: ./offline.mjs#a
  b: ./offline.mjs#b
exports:
  cli:
    review:
      commands:
        check: lib#cli/stamp
```

1. 在 `app/` 执行 `jr review check echo " hello "` 得到 `HELLO`，同路径的 `--help` 可读。请求 `run: {$lib.route: {text: " hello ", via: {$a: {}}}}` 得到 `a:HELLO`，把 `$a` 换成 `$b` 得到 `b:HELLO`。
2. 在 `stamp/` 依次执行 `global-jr build`、`global-jr publish`，按[升级样例](#升级与恢复)部署。直接运行 `global-jr stamp echo " hello "` 返回 `HELLO`；使用方改为下节的发行绑定并安装后，原挂载命令报“不是结构化命令树”。
3. 在另一空白全局环境从作者目录执行 `global-jr use .`。只把 `guide.txt` 改为 `v2` 后重试，同版替换被拒绝，原锁不变。

## 升级与恢复

1. 把 `stamp/feed/` 的内容放入隔离的 `JR_HOME/sources/local/stamp/`。执行 `global-jr use stamp --source local` 和 `global-jr link stamp`。
2. 把 `app/jr.yaml` 的 `lib` 改为 `{project: stamp, version: "1.0.0", source: local}`。在 `app/` 执行 `global-jr install --project .`，保存下面五个文件的内容作为对照。
3. 另建一个名为 `stamp`、版本为 `2.0.0` 的包，导出与原版不同的动作。用 `pnpm pack` 打包后，在 `app/` 中用 pnpm 添加该本地压缩包。

实测 Node 目录下为 2.0.0，`lib` 仍锁定 1.0.0，项目和全局的 `jr.yaml`、`jr.lock` 及全局启动脚本均未改变。[来源判定](design.md#来源与操作范围)必须按绑定区分这两个对象。

回滚核对包清单、工作区锁、实际解析模块、JR 清单与锁、受管链接和命令输出。以下工作流均已在基线通过，从 JR 仓库根用 `node workflows/<文件名>.ts` 运行：

- [sources](../../workflows/sources.ts)、[versions](../../workflows/versions.ts)：同名源、下载与启用、临时选版、更新失败保留原版。
- [install](../../workflows/install.ts)、[install-author](../../workflows/install-author.ts)、[artifact-store](../../workflows/artifact-store.ts)：链接归属、独立选版、同版保护和离线补件。
- [project-host](../../workflows/project-host.ts)：旧任务按原来源、版本和摘要恢复，缺件或同版换件时隔离旧任务。补回原件后旧任务累计只提交一次。
