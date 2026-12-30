---
title: 按全局环境互斥安装写入，绑定生效后再建发行链接
id: 261230-serialize-global-install-writes
status: active
alignment: aligned
createdAt: 2026-12-30T08:24:04Z
purpose: 更新时让新命令对应已保存的绑定，移除后不遗留并发创建的旧命令
background: 发行直链不读全局锁，更新时可能先执行新版，移除时也可能被另一个写入者重新创建
decision: 同一全局环境的安装与链接写入互斥，撤旧链后保存绑定，再建新链，失败按逆序尝试恢复
tags:
  - installation
  - recovery
relations: []
---

## 目的

让全局更新发布的短命令指向已经保存的发行绑定。移除绑定时，其他安装操作不能借着仍可见的旧绑定把命令建回来。

## 背景

[交错实验](../investigations/261230-managed-switch-isolation.md)中，更新先改了命令，另一个进程仍查到旧版本。移除中途重新建链，两个写入者都成功，最终命令却失去了绑定。
[发行直链](261230-bind-links-to-global-dispatch.md)直接执行制品，启动时不读声明或锁。单独保护查询或最后一次文件替换，都无法约束已经按旧绑定决定建链的写入者。

## 决策

- 采用: [安装管理](../../../plugins/install/docs/dependencies.md)按本机同一全局环境协调绑定和链接写入。建链、撤链也要参与互斥，从核对绑定到发布或撤销完成，竞争者遇到冲突应停止，重试时重新读取。
- 按[归属证据](261230-verify-global-install-targets.md)撤下受影响的旧链接，保存声明和发行锁，再建新版直链。允许短命令暂时不可用。失败时按相反顺序尝试恢复，遇到外来替换要保留现场并指出未恢复的部分。
- 查询和启动仍按原入口读取，可能跨过写入时点。旧版写入者和外部编辑器不参与互斥。[切换默认宿主](261230-switch-only-default-jr.md)仍由部署单独处理。
