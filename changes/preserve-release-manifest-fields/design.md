# Design

由构建方映射目标字段，发行方和读锁方保留其余数据。

## Context

[字段保留决策](../../docs/records/decisions/261226-preserve-manifest-fields-by-default.md)约束交付清单。
[`build.json`](../../plugins/build/index.ts) 是构建记录，`manifest` 保存摘要；根数据仍取自经摘要核对的源清单。

## Goals / Non-Goals

保留键、类型、值与结构。入口选择、资源收集和公开查询摘要各用自己的契约。

## Decisions

### Intended Change

| 目标 | 对源数据的处理 |
| --- | --- |
| [插件包](../../plugins/declarations/manifest.ts) | 沿用 `deliveryDefinition` 对顶层作者命令与开发绑定的处理；保留可重新挂载的命令树和片段 |
| 全量独立构建 | 在 `exports` 副本上替换编译后的命令、动作和契约。命令树编入模块；原样保留其他导出组。构建回执只统计实际交付的入口 |
| 部分构建 | 在全量规则上仅保留选中的命令、动作及其可用服务和触发规则，移除失效默认项。自定义组中的同名数据不参与入口枚举 |
| 版本与索引清单 | 移除顶层 `commands`、`buildRuntime`、`buildWorkers`、本机 `deployment` 和已编译进启动器的 `defaultCli`。按构建结果映射导出、设置、文档与资源 |
| 发行地址 | 按各自目录换算制品与依赖地址，仅索引写 `versions`。排除已内联和未交付的绑定，交付的绑定去掉 `dev`，保留其他数据 |
| [离线快照](../../plugins/delivery/releases.ts) | 还原交付声明，依赖改指本地副本，剥离锁内来源与平台信息 |

[`pinData`](../../plugins/sources/release.ts) 继续校验发行结构。已校验字段沿用原布局；其余声明放入锁内可省略的 `manifestFields` 对象，包含自定义导出组和保留绑定上的附加数据。

用户的 `source`、`platform` 或同名 `manifestFields` 都是该对象内的数据。写缓存和快照时先拆锁，再还原声明；附加数据与已校验的导出、依赖地址等重复定义时报错。

### Resulting Impacts

[旧读者会忽略新键](../../docs/records/investigations/261226-manifest-field-loss.md#旧锁的缓存身份)。新读者按原顺序重建旧锁，无附加数据时不写新键。
保留新字段需使用支持它的读写工具，旧工具重写后的缺失内容无法从锁恢复。新数据参与同版内容核对；逐层处理依赖，使用方的本地配置留在使用方。

插件包回填编译路径时只改根脚本与命令树的调用目标。命令旁的数据即使是同一个源文件名或形似引用，也保持原值。
对 `$merge: [lib#cli, ...]`，公开名未必是原始命令表的直接键。独立构建须从对应声明取脚本附加数据；插件包交付部分命令时，不能保留会重新公开整组的挂载。
随版提供方的设置按交付目标映射：内联外置 Schema，补足默认设置标识，使使用方离开源码后仍能读取。

## Risks / Trade-offs

[缓存路径](../../plugins/sources/cache.ts)依赖键序，内容相等不足以证明可以复用。用基线版本写出的锁和目录验收。
默认保留也会把以往碰巧被丢弃的私有数据交付出去；逐项核对仓内作者配置，测试只用合成值，凭据留在清单外。

## Open Questions

无。
