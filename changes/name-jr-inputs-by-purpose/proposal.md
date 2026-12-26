# Proposal

实施计划：用具体用途命名 JR 的输入、来源和提供方。

## Why

同名 project 字段代表发行名称、清单、构建目录、作者调用参数和入口提供方，容易误认为同一模型。

## Outcome

新写法能区分各个角色，用户已有声明、授权、制品与原单仍按原义读取。

## Scope

### Intended Change

迁移发行名到 release，服务目标到 manifest，构建输入到 directory，作者调用到 invocation，入口来源到 provider，消费目录到 consumerDir。

### Resulting Impacts

同步解析、可见性、构建制品、文档示例、CLI、测试及旧格式读取；不改已安装路径、外部工具契约、冻结键和旧件。
核对直接接入源码时的开发授权摘要，以及旧版引用结果交给新版审阅动作的情况。

## Success Criteria

新输入能完成构建、查询、安装和托管；旧配置不被隐式重写，旧件继续可读，歧义输入拒绝，保留历史任务的绑定身份。

## Affected Owners

plugins/sources、install、build、distribution、delivery、service、declarations、manager、cli、runtime、extensions/project-review、相关脚本、示例和指南。
