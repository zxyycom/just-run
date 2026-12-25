# Proposal

按内容判断安装包兼容性的实施计划。

## Why

所有安装包都锁定制作机，纯脚本也要分平台交付。

## Outcome

同一份可移植制品能用于不同目标，已知冲突提前报告。

## Scope

### Intended Change

从运行依赖、作者声明和文件布局判定要求，保留 Node 下限。

### Resulting Impacts

统一归档、安装、受管目录启动和升级的判断，兼顾已有安装。

## Success Criteria

对照通用包和受限包，验证拒绝不符目标、隔离安装和升级失败保护。

## Affected Owners

plugins/delivery、目录安装指南与交付测试。
