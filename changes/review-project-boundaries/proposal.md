# Proposal

让项目作者在交付前查清目录外依赖和还需实测的部分。

## Why

CLI 的绑定列表为空，构建却要调用根脚本。只核对直接绑定或只看打包成功都可能漏掉离开仓库后的依赖。

## Outcome

可以从指定清单审阅声明，选择补查 JS/TS 导入，定位依赖的阶段、来源与目标。JR 用同一动作审阅根项目、插件和示例。

## Scope

### Intended Change

复用清单展开与构建解析，提供可单独使用的项目审阅插件；用结果核对仓库目录和工具职责，处理已证实的不合理依赖。

### Resulting Impacts

审阅默认只读、提供提示。构建解析只对显式选择的受信源码运行，保持现有制品检查语义。

## Success Criteria

在隔离消费项目验证目录内外、间接导入与未知项可区分，复验门禁和独立交付。

## Affected Owners

[Declarations](../../plugins/declarations/README.md)、[构建](../../docs/distribution/build.md)、[根项目](../../jr.yaml)和[开发指南](../../docs/development/guide.md)。
