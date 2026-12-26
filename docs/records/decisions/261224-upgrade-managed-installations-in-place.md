---
title: 在原安装目录升级 JR 或应用并保留现场状态
id: 261224-upgrade-managed-installations-in-place
status: active
alignment: aligned
createdAt: 2026-12-24T10:14:07Z
purpose: 用户在相同路径升级安装内容，继续使用原有的配置和数据，失败后仍能运行旧版
background: 依赖更新能切换项目绑定，但不能识别整个安装根下哪些文件属于发行版，哪些属于现场
decision: 显式升级只切换同一安装的受管内容，保留现场配置、数据和未受管文件，验证失败时保留旧版
tags:
  - deployment
  - installation
  - project-delivery
relations: []
---

## 目的

让用户从原路径使用新版 JR 或应用，不必搬迁现场设置和业务数据。在线取件与离线升级采用相同的保护规则。

## 背景

[现有更新](../../../plugins/install/docs/releases.md#持久切换)按使用方别名更新依赖和锁。升级整个[安装目录](261224-install-from-sources-or-one-archive.md)还涉及入口、随版默认值和资源。直接覆盖目录可能抹掉用户改动；只替换入口又可能让新版读到旧资源。

## 决策

- 采用: 支持显式原地升级。先凭安装清单核对目标身份和受管文件，再准备、校验和切换整套新版。未知目录、身份不符或文件归属冲突时停止。升级失败后旧版仍能从原路径使用。
- 只替换或移除归本次安装管理的制品。保留现场配置、业务数据和用户文件，包括自定义数据位置。撤销某个现场覆盖后采用新版默认值。
- 安装升级不等于[切换服务绑定](../../composition/tools.md#托管动作换版)。沿用[原任务绑定](261216-freeze-hosted-bindings-per-submission.md)，保留恢复所需的旧件；状态无法兼容时先按[恢复约定](../../../plugins/service/docs/operations/recovery.md#升级和回退)处理。
