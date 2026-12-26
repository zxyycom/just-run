# Proposal

实施计划：按实际用法组合设置与 JR，消除已复现的入口间干扰。

## Why

读取设置的用户希望直接用动作计算默认值。当前两套包要求使用者自行选包；仅检查声明也会加载编辑器。分派、作者命令和部分业务插件存在类似的无关前提。

## Outcome

受信配置可在字段内调用动作，也能保留整份请求。只选分层解析、声明校验、命令分派、离线检查和回执定位时不执行无关逻辑。

## Scope

### Intended Change

合并 settings-requests 的受信实现到 Settings 主入口，按用途暴露 layers 和 schema。迁移消费者，调整命令分派、作者请求、System One 和 Image Kit。

### Resulting Impacts

同步声明发现、CLI 预检、业务异步读取、随版制品、开发清单、锁、既有用法与文档。保持普通对象语义、授权、既有请求文件和独立命令行为。
本地装配按命中的动作检查组合内部部署；消费者按操作复用取值结果，考虑预设、文件参数和筛选无结果的情况。单次及复用的 Python 进程读取拼版文件后，可向当前调用补取缺省字段。

## Success Criteria

普通字段由受信全局或用户层单键动作按需取值，既有合法对象数据不执行；显式覆盖、查看和拒绝路径不执行。保留多字段和频率选择。离开仓库可使用默认包和单项入口。

## Affected Owners

plugins/settings、local、declarations、manager、build、native-process、extensions、scripts、requests、tests 与使用指南。
