# Proposal

本计划让四个媒体 Kit 共用一处维护的 Python 适配器，各自仍能独立交付。

## Why

[维护说明](../../plugins/native-process/docs/python.md#维护单次入口)要求手工同步四份 `python.mjs`。
[一致性测试](../../tests/integrations/media-settings.test.ts)能发现漏改，却不能完成同步。直接删掉副本又会破坏各 Kit 的本地导入。

## Outcome

作者只改 [Native Process 的单次入口](../../plugins/native-process/python.mjs)，一条命令更新 Audio、Image、Plot、Video Kit。
使用方按原有依赖准备任一 Kit，无需同步即可调用源码、制包或构建独立命令。

## Scope

### Intended Change

保留四份随源码交付的普通文件，由仓库命令显式同步。沿用只读检查，不改媒体业务、输入规则、进程协议或默认装配。

### Resulting Impacts

维护说明和漂移诊断指向同一修复命令。分开验证源码、可挂载插件包和独立命令，排除本仓依赖链接的影响。

## Success Criteria

- 改源后一次同步更新四份，重跑零写入。只偏离一份也能被检查点名，检查不回写。
- 每个 Kit 的三种交付方式通过相同正反例。无需另取适配器或其他 Kit，不增加联网、发布或构建前生成步骤。
- Native Process 保留清单名称、简述和 README 的真实用例，不为发现或同步增设 JR 动作。

## Affected Owners

- [Native Process](../../plugins/native-process/README.md)：单次适配器及维护说明。
- [Audio](../../plugins/extensions/audio-kit/README.md)、[Image](../../plugins/extensions/image-kit/README.md)、
  [Plot](../../plugins/extensions/plot-kit/README.md)、[Video](../../plugins/extensions/video-kit/README.md)：动作与随包文件。
- [仓库脚本](../../package.json)：同步入口；[选测](../../scripts/gate.ts)和[媒体验证](../../docs/testing/integrations.md#媒体输入与进程寿命)：回归检查。
