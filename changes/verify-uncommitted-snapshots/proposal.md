# Proposal

本草案只规划跨环境验证：将另一工作区未提交的 JR 改动交给 Windows 做一次实验。

## Why

同机的消费项目已可[直接试用本地开发制品](../../docs/development/local-trial.md)，无需推送、容器或 PR。只有改动和验证环境分离时，才需要把选定内容交给 Windows，并能确认测到的是哪一版。

## Outcome

拟由开发者明确选择本次实验内容和已登记的验证场景。Windows 按实验编号主动取回固定快照，在隔离目录运行并返回可追溯的结果。实验无需 Git 提交，结果只属于本次快照，已验证开发版和日常安装继续使用原版本。

取件与验收见[设计](design.md)。已推送分支的持续更新另见[推送后同步草案](../sync-windows-dev-on-push/proposal.md)。
