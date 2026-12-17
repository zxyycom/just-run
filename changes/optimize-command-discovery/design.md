# Design

将按名称查找一条命令与枚举全部入口分开，先用清单读取量验证优化，再比较端到端耗时。

## Context

项目未设置 `defaultCli` 时，[invokeProject](../../src/environment.ts) 先调用 [discover](../../src/discovery.ts) 取得入口列表，再按名称选择命令。测量时，[listProject](../../src/project.ts) 会沿项目依赖递归读取清单。无关业务模块没有执行。

以下是开发工作树在 Windows、Node.js 24.20.0 下的历史样本。三组都执行同一个本地字符计数动作，返回 `5`。

| 无关项目数 | 读取的不同 jr.yaml 数 | 根声明解析 | 完整入口枚举 | 独立进程执行命令 |
| ---: | ---: | ---: | ---: | ---: |
| 0 | 1 | 1.15 ms | 1.37 ms | 138 ms |
| 20 | 21 | 1.45 ms | 23.80 ms | 171 ms |
| 100 | 101 | 2.05 ms | 104.48 ms | 278 ms |

复测时在空的临时 `JR_HOME` 下[构建 jr](../../docs/installation.md#构建并安装-jr)。准备三份使用方项目，根清单的 `exports.cli.notes.commands` 都将 `count <text>` 直接绑定到 `./count.mjs#count`，函数返回 `text.trim().length`。仅改变 `plugins` 中无关本地项目的数量，每个项目单独声明一个 `ping` 动作。

从各项目目录执行 `node <构建出的 jr> notes count hello`。预热一次后交替测 11 轮，每次新建进程，记录中位数。另行跟踪清单读取路径；在同一进程分别测量 [readProjectDefinition](../../src/manifest.ts) 和 `listProject`。三列耗时独立测量，不能相加。

## Goals / Non-Goals

优先减少目标明确时的无关文件读取。范围限于命令查找；列表筛选、语言选型和调度器吞吐量另行评估。

## Decisions

### Intended Change

暂定先按目标名称定位本地显式声明，按需沿别名或转导查找。需要完整枚举的调用保留列表路径。先复测届时的实现，再判断是否还需要额外索引。

### Resulting Impacts

三组样例中，直接命中本地命令时，无关项目清单读取数均应为零。对照命令输出、退出码、逐级帮助及完整列表；再用经依赖转导的命令验证选版、相对路径和目标缺失诊断。比较同机优化前后的中位数，不把历史毫秒值设为跨机器门槛。

## Risks / Trade-offs

跳过依赖遍历也可能跳过名称冲突或循环诊断。实施时按届时的命令可见性规则区分影响目标解析的错误与仅在全量检查时才需发现的错误。

## Open Questions

批量转导产生的同名候选能否在读取根声明时确定？若必须查看依赖，哪些候选会影响本次命令的唯一性？
