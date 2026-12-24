# Design

以一个结构化构建请求表达交付选择，由各目标负责兑现自己的运行条件。

## Context

[构建命令](../../plugins/build/commands.ts)面向终端。`build` 和 `pack` 还会[分派作者请求](../../src/build.ts)。JR [自举请求](../../requests/build.yaml)里的 `$pack` 是独立构建动作的本地别名，不是生成插件包的命令。独立入口与插件包已[共用编译函数](../../plugins/build/compile.ts)，[离线应用](../../plugins/delivery/bundle.ts)还要读取完整 JR 制品与项目锁。

## Goals / Non-Goals

统一调用和结果，保留各目标必要的校验和生成步骤。构建选择属于一次[普通请求](../../docs/execution/requests.md)，无需新增配置体系。发行源发布、启用、安装和服务启动仍是单独操作。

## Decisions

### Intended Change

1. 以 `builder.build` 表示调用方显式绑定的构建动作。CLI 只做预选和作者命令分派，底层动作直接接受项目与选项，不递归调用作者命令。先核对三条现有命令的全部产出，尤其是后续 `publish` 依赖的构建记录。
2. 先选入口，再沿实际引用收集依赖和资源。将“是否要求存在”与“编入代码、随目录携带、保留外部引用”分开。区别 JR 绑定别名和 Node 包名，冲突时指出声明位置及引用路径。显式选择优先于预设，但不能破坏目标的交付保证。
3. 按[可选绑定交付决策](../../docs/records/decisions/261224-select-optional-bindings-at-build-time.md)处理缺件。默认独立构建缺件即失败，显式精简才省略指定的可选回调。插件包默认保留外部引用，离线应用按消费项目的锁交付。
4. 返回目标、制品路径、已交付入口与依赖处置结果。错误按动作失败报告。CLI 负责展示结果，参数和输出调整时同步[命令说明](../../docs/distribution/build.md)和调用示例。

### Resulting Impacts

| 预设 | 默认保证 | 区分对错的用例 |
| --- | --- | --- |
| `build` | 按入口准备实现和资源，保持独立入口自足 | 移走源码后验证：完整版能刷新，精简版即使作者已安装插件也只在请求刷新时报缺包。 |
| `pack` | 保留可组合声明，包依赖默认交给消费方 | 选一个允许内嵌的库，另一个保留外部导入，改挂后验证两者的真实来源及声明一致性。 |
| `bundle` | 同平台按锁带齐受管文件 | 指定必须包含的依赖已被消费项目锁省略时报告冲突，不改原锁；完整包在没有包源的目录中启动。 |

用[组合构建](../../tests/distribution/build-composition.integration.ts)、[插件包](../../tests/distribution/plugin-package.integration.ts)和[离线安装](../../tests/distribution/project-delivery.integration.ts)核对默认行为。与 `defer-optional-plugin-bindings` 联验精简版和完整版，明确哪些回调允许缺席。同步[组合交付说明](../../docs/distribution/composition.md)与各目标的使用示例。

## Risks / Trade-offs

静态导入的模块即使列为可选，也可能是启动所需。只有能证明省略后仍可运行的组合才允许精简。保留外部依赖的命令不能继续声称[独立自足](../../docs/records/decisions/261218-preserve-composition-in-plugin-packages.md)。不同版本或同名依赖不能因名称相同被合并。

## Open Questions

无。

## Implementation Observations

[构建动作](../../plugins/build/artifact.ts)按目标接收命名选项。插件包可以把普通 Node 库编入入口，保留其他库的导入；JR 项目引用、依赖外部资源定位的库不按普通库内联。选择公开入口时，固定请求仍需的内部动作保留在提供方。调用方若在执行时决定目标，应一并选中所需动作或保留完整导出。离线应用依消费项目的锁和实际恢复结果核对根项目的包别名。
