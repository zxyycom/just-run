# Proposal

本计划分开基础值操作、模块绑定和任务预检，让下游按需导入，旧代码无需改写。

## Why

[Capabilities](../../plugins/capabilities/index.ts) 只用 `child` 和 `plainObject`，却加载了定义 `compose` 的动作模型。
[绑定模块](../../plugins/actions/bind.ts)时，调用方已给出选项，检查函数导出却还要加载槽位解析。只看返回值发现不了这些依赖。

## Outcome

不加载动作模型也能处理值与指针、匹配能力、校验已有值；不加载槽位解析也能用已有选项绑定模块。
需要槽位的调用仍在原阶段得到相同结果或诊断。

## Scope

### Intended Change

- 在 Contracts 内分开值工具、导出检查、绑定选项和通用槽位操作。保留原包根和子路径，按[调用方](../../docs/architecture/dependencies.md)需要调整导入。
- Schema 区分已有值校验与任务预检。不拆包，不改变匹配、动作可见性或执行规则。

### Resulting Impacts

- 同步安装前引导、声明构建、随版动作及受影响插件的用法。
- 为后续本地输入识别保留可复用的值和槽位导出。具体来源与交接授权不属于通用规则。

## Success Criteria

1. 在新进程中阻断模型或槽位实现，基础操作仍成功；确需该实现的对照操作命中拦截，解除后成功。
2. 旧导入可编译和调用。指针转义、匹配三态与依据、模块钩子、预检定位、回调取用和组合接续均兼容。
3. 未安装根依赖时能启动开发准备。仓库外按声明恢复的源码、脱离源码的制品分别可用，插件说明中的用法可复现。

## Affected Owners

- [Contracts](../../plugins/contracts/README.md)、[Actions](../../plugins/actions/README.md)：值、槽位、绑定及包导出。
- [Schema](../../plugins/schema/README.md)、[Capabilities](../../plugins/capabilities/README.md)：校验、预检和能力匹配。
- [开发引导](../../scripts/dev-plugins.ts)、[库构建](../../plugins/build/library.ts)、[随版资源](../../scripts/resources.ts)。
