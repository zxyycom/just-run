# Proposal

本计划让调用方共享文件锁和包名判定，各自解释业务含义。

## Why

pnpm 锁工作区失败时，底层错误却提示检查调度器。pnpm 只为校验随版包名引用 Sources，虽然不加载选源器，独立准备源码仍要处理指向 Sources 的链接。Settings 另有一份相同的名称规则。

## Outcome

离开 JR 仓库，调用方仍能单用文件操作，pnpm 不带 JR 选源实现也能校验随版包；同一名称在各入口判定一致，同一把锁发生竞争时由使用方给出准确提示。

## Scope

### Intended Change

- 保留 Paths 的本机互斥机制，分开 Service 状态独占、启动等待和 pnpm 工作区冲突的处理。
- 核对文件、位置、指纹及包名入口的实际依赖。集中包名判定，解除仅为验名而引入的选源依赖，不重做基础值契约。

### Resulting Impacts

同步受影响的模块导出、直接依赖、包锁和插件说明。核对 Settings 独立校验、既有包名调用方和真正需要选源的路径；不改变包管理器选版、发行锁或服务恢复协议。

## Success Criteria

- 同一路径不能同时持锁，释放后能重取。启动竞争仍可复用服务，pnpm 失败不再暗示调度器占用。
- 仓库外分别证明实际加载和按锁恢复所需的依赖；非法名称在原字段被拒，合法名称不能绕过依赖声明、安装身份或来源检查。
- 受影响的每个核心插件都能从自身清单和 README 找到真实入口并复现最小用法，只有一个函数也不例外。

## Affected Owners

[Paths](../../plugins/paths/README.md)、[Sources](../../plugins/sources/README.md)、[pnpm](../../plugins/pnpm/README.md) 与 [Service](../../plugins/service/README.md)；名称规则另核对 Settings、Declarations、Install、Build 和 Delivery。Inputs 仅复验文件交接。
