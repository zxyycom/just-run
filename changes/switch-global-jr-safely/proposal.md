# Proposal

[#22](https://github.com/zxyycom/just-run/issues/22) 的实施计划：受管切换与回退只更新部署的 `default.json`。

## Why

同一部署可以服务多个 Home。用户要换默认 JR，既要知道哪些调用会跟随，也要保留各自的插件、链接和服务。把换绑和迁移放进切换，会让旧入口和全局查询看到不同版本；退回默认值也无法恢复这些改动。

## Outcome

用户能离线预览指定项目和 Home 的选版差异，确认后切到已加入的受信安装，或重新确认退回上一个默认身份。中断后可从独立的 `jr-admin status` 核对实际结果。

## Scope

### Intended Change

- 按[只切默认引用的决策](../../docs/records/decisions/261230-switch-only-default-jr.md)收缩 #22。保留预览、确认、单文件发布及一步回退，删除联合迁移专用的实验屏障、事务日志和状态字段。
- 沿用 [#21 的受管选版](../../docs/records/decisions/261230-select-trusted-jr-before-launch.md)。准备、试用、加入与切换分开；保留首次加入中断后的续办。
- Home、插件绑定、命令链接和服务由各自入口管理。不新增整套环境切换或迁移命令，不接管旧链接、修改项目依赖或启停服务。

### Resulting Impacts

项目和 Home 参数限定预览范围，不能把默认值限定在这些目录内。共用部署的其他调用也可能换版。管理输出、使用说明和测试须区分默认引用、可选集合与独立管理的资源。

## Success Criteria

1. 预览、取消和无差异操作零写入。报告前后宿主、提供方、冲突、未知、未评估范围和拟写文件；确认时若凭据、输入或修订不符，拒绝发布。
2. 切换和回退只替换 `default.json`，保留旧安装和一步前值，回到旧身份也生成新修订。集合、声明、锁和链接原文不变；服务启动来源不变。
3. 固定集合时，锁定和范围项目保持选版；无宿主要求的项目、受管全局入口及显式跟随链接随默认值变化。回退不撤销加入。首装续办只补发集合。
4. 启动、预览、发布和核查均不依赖实验事务；`status` 不再输出 `pending`、`transaction`，仍报告安装核验结果和错误。

## Affected Owners

- [Launcher](../../plugins/launcher/docs/managed.md) 与 [Paths](../../plugins/paths/package.json)：管理协议、分派、部署互斥和实验代码清理。
- [安装与链接](../../plugins/install/docs/commands.md)、[具名实例](../../plugins/service/docs/operations/instances.md)：核对独立管理边界；[受管入口专项](../../docs/testing/entrypoints.md#核对受管入口)承接回归。
