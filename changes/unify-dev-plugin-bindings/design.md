# Design

项目读取一份绑定表，构建工具据此选择本次要交付的依赖。

## Context

以下为实施前的观察，源码链接按移交后的归属维护。

在 `e60bd92` 上用同一份本地发行源对照：声明在 `plugins` 时，按名称和清单路径安装都能写锁并调用。改到 `devPlugins` 后，安装返回成功但未写锁。作者命令按名称引用时报声明错误，按清单路径引用则再次提示安装。

- [依赖收集](../../plugins/install/release.ts)只遍历 `plugins`。[项目加载](../../plugins/project/loader.ts)另用作者模式和独立的动作表处理 `devPlugins`。
- [交付清单读取](../../plugins/project/manifest.ts)在展开前后移除两项作者字段。[构建动作](../../plugins/build/artifact.ts)允许 `build` 和 `bundle` 传 `bindings`，`pack` 目前拒绝该参数。

## Goals / Non-Goals

落实[开发插件的交付选择](../../docs/records/decisions/261225-scope-dev-plugins-to-delivery.md)。保持作者命令、运行时可选性、包管理器及仓库开发范围各自的职责。

## Decisions

### Intended Change

目标写法如下。`dev` 属于使用方的绑定，省略或写 `false` 时沿用普通交付规则。

```yaml
plugins:
  settings: ./plugins/settings/jr.yaml
  review: {project: document-review, source: local, dev: true}
  pack:
    module: ./plugins/build/index.ts#pack
    slots: [/project]
    dev: true
```

1. **声明一次。** 只维护 `plugins` 一张表。读取绑定时校验 `dev` 并保留来源位置，再把来源和动作参数交给各自的解析器。普通绑定仍可简写。
2. **按普通规则使用。** 移除作者专用的动作表。安装、查询、设置发现、挂载和执行共用绑定。发行源走 `jr.lock`，Node 包走 pnpm；更新来源或版本时保留 `dev`。
3. **只在交付时选择。** 作者请求仍能使用构建工具。交付副本先计算所选绑定，再收集实现和资源。选入的绑定按普通依赖交付，移除本项目的 `dev` 标记。顶层 `commands` 仍归作者。

沿用[构建动作](../../docs/distribution/build.md#在请求中选择构建目标)的 `bindings: {review: include}`，按目标项目的直接别名选入。以下为交付语义：

| 目标 | 默认 | 显式选入后 |
| --- | --- | --- |
| `build` 独立入口 | 排除开发绑定 | 把选定入口实际用到的实现编入制品 |
| `pack` 可组合包 | 从交付清单排除开发绑定 | 保留可挂载声明，按包规则交付实现或依赖引用 |
| `bundle` 离线应用 | 从应用依赖中排除开发绑定 | 按应用的锁备齐所选依赖，在隔离目录运行 |

### Resulting Impacts

- **公开范围**：有 `exports` 时仍只公开列出的入口；[省略时](../../docs/projects/create.md#本地项目)依赖按别名公开，含带 `dev` 的绑定。需要保持私有的工具应由项目显式限定导出。
- **运行时可选性**：保留 `optional` 对直接包依赖的既有约束。对同一包分别切换 `dev` 和 `optional`，验证默认交付与缺包处理互不替代。
- **构建结果**：默认排除后，若选定入口仍有必需路径指向该绑定，建议在构建时报出入口、别名和选入方法。只有[允许缺席的路径](../../docs/distribution/composition.md#选择可选回调的交付方式)才可缺席。
- **依赖共享**：按绑定决定是否交付，按其余入口实际需要保留共用模块。独立核对 pnpm 文件规则和资源声明，避免只删清单字段就断言文件也已排除。
- **验收**：把同一工具分别声明为本地模块、相邻项目、发行源和直接包依赖。对照普通请求与作者命令、显式与隐式导出、默认与点名交付。移走作者目录，再从各类制品核对行为。

## Risks / Trade-offs

顶层 `devPlugins` 是不兼容变更。遇到旧字段时拒绝读取，提示移至 `plugins` 并设置 `dev: true`，同时检查隐式导出。

[现有测试](../../tests/projects/project.test.ts)把本项目普通请求看不到开发动作当成正确结果。调整时保留跨项目私有动作隔离的断言，另验本项目可调用。

把反复手工搭建发行源的对照实验纳入[安装测试](../../tests/installation/install.test.ts)。复用[隔离工作区](../../tests/support/workspace.ts)准备临时项目和 `JR_HOME`，在全新环境验证首次安装与按锁恢复，开发者直接复跑测试即可。

迁移[根项目](../../jr.yaml)的 `pack`、`release` 和 `prepareRelease` 时保留插槽及回调声明。用同一检出生成默认 JR 和带选定工具的制品，验证构建阶段可用工具、交付阶段按需排除。

## Open Questions

已决：三个目标共用构建动作的 `bindings`，通过请求选择直接别名。独立入口按实际引用编入；插件包交付包内声明，外部 Node 项目包要满足生产依赖规则。离线应用可选入直接开发包，在隔离副本交给 pnpm 重算并核对保留的锁。源码和源锁不改。

### 验收记录

- Linux x64、Node 26.8.2，pnpm 11.9.0 离线。普通请求与作者命令均可用同一别名，显式与隐式导出、`dev` 类型、旧字段拒绝、可选包缺席和按锁恢复通过。
- `node tests/installation/manage-tools.integration.ts` 核对安装与恢复。版本写回保留经引用或合并取得的标记，锁中只记依赖身份。
- `node tests/distribution/dev-binding-build.integration.ts`、`package-policy.integration.ts`、`ignored-optional-delivery.integration.ts` 和 `release.integration.ts` 通过。实查打包后清单、离线安装后运行、同包多别名及被排除的必需路径。
- 已同步[项目清单](../../docs/projects/manifest.md)、[插件包](../../docs/distribution/package.md)、[离线交付](../../docs/installation/directory.md)和[绑定决策](../../docs/records/decisions/261225-scope-dev-plugins-to-delivery.md)。
