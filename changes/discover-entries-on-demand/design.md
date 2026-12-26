# Design

先确定本次可见的入口和版本，再按列表或详情选择要读取的声明。

## Context

[`queryEntries`](../../plugins/manager/discovery.ts) 先取完整入口再裁成 [`summary`](../../plugins/declarations/details.ts)。
混合列表经 `readAll`，动作列表经 [`actionEntries`](../../plugins/declarations/resolution.ts) 调用 `parseAction`。两条路径都可能提前读取契约。

## Goals / Non-Goals

列表和搜索复用[公开范围](../../docs/records/decisions/261226-expose-only-declared-entries.md)与选版结果。`show` 的公开输出和作用域不变，搜索自行组合多个范围。

## Decisions

### Intended Change

1. **Sources 选版本**。从 [`findDependencySource`](../../plugins/sources/source.ts) 分出只读选源路径。摘要核对来源、版本、缓存锁与安装清单的一致性，保留路径边界与同版冲突检查。
   解析锁文件后只解释选源字段，绕过逐动作的契约检查和 `materialize` 的制品读取。沿用原有缓存身份和逐字节核对：整份锁和安装清单参与序列化。
2. **Declarations 定位入口**。保留 `openScope`、`privateAction` 的冲突判断，以及命令签名、挂载和别名解析。
   在 `publicAction` 调用 `actionDeclaration` 之前分出定位结果，保留声明来源、提供方、项目版本、种类与公开名。混合列表共用本次选源。
3. **Manager 请求摘要**。用 `scope-manifest-expansion` 的子字段选择，在展开前只取动作的 `description` 和 `version` 及项目回退值。
   对内部绑定和相关依赖也只取定位所需字段。混合列表按原顺序合并动作与命令，点查沿用完整入口。

### Resulting Impacts

将轻量选源传入 [`scopedDependency`](../../plugins/declarations/resolution.ts)，让挂载、判重和直接查询走同一路径。
[浏览结果只证明声明可见](../../docs/records/decisions/261226-separate-entry-browsing-from-artifact-checks.md)。
同一锁定项目内，甲的契约文件缺失不应阻断乙的详情。点查核对所用文件，安装、打包和实际执行继续核对原有依赖。

[安装检查](../../plugins/install/install.ts)、[制包](../../plugins/build/package.ts)和[示例验证](../../plugins/local/examples.ts)仍请求完整条目。区分只含定位信息的摘要和可验证返回值的动作，保留默认 `listEntries` 和 `actionEntries` 的调用契约。

使用轻量选源的 `deps <别名>` 和[批量文档定位](../../plugins/declarations/documentation.ts)必须对同一发行版给出一致结果。
只在需要返回映射资料时核对该文件；旧发行版缺映射时不能用源码目录的 README 回退规则猜测。

## Risks / Trade-offs

`schema: ./types.yaml#/input` 在绑定前就可能读文件，单改 `bindingOptions` 不够。
文件兼作声明来源时允许读取必需片段，另用可观测属性验证是否取用了契约。

## Open Questions

无。
