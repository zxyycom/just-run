---
title: 离线部署时分开 JR 发行版与项目依赖
id: 261224-separate-jr-and-project-dependencies
status: active
alignment: aligned
createdAt: 2026-12-24T09:54:56Z
purpose: 使用方能一次交付 JR 和项目，换机后仍从各自的目录加载选定的插件与依赖
background: 随版库与应用依赖可能同名不同版，混放会让项目的实际取用受 JR 的安装内容影响
decision: 部署包复用 JR 发行制品，分目录保存 JR 和项目，项目依赖按原锁组织并从项目内解析
tags:
  - deployment
  - just-run
  - project-delivery
relations: []
---

## 目的

让同一份部署包在不同目录展开后，都能运行指定版本的 JR 和业务项目。维护者能分别核对 JR 自带的能力和项目实际加载的依赖。

## 背景

[JR 本身也是项目](261217-compose-just-run-as-a-project.md)。例如，完整发行版随附的 [Settings 包](261224-deliver-settings-as-node-package.md)可以供应用安装，但已有应用可能锁定了另一版。把两者放进同一份依赖树，会让更新 JR 或漏打项目依赖改变应用的导入结果。

## 决策

- 采用: 离线部署的目标目录就是应用的安装根。安装完成后直接从这里运行，无需保留原包或再安装到全局环境。安装根内分目录保存 JR 发行版和业务项目。JR 的入口、默认插件和配套资源由发行清单确定，业务项目保留自己的清单、插件、资源和依赖树。
- 应用入口根据自身位置定位安装根，显式选择随附的 JR 和业务项目。这样从另一个项目启动时也不会误用它的同名动作。普通 [JR 命令的环境选择](261217-select-command-environments-explicitly.md)保持不变。
- JR 发行依赖与 [Node 依赖](261218-delegate-node-dependencies-to-pnpm.md)各按原锁准备。随版库匹配锁定制品时可以复用内容，业务模块仍从项目内解析。缺件在打包时报告，不能借用 JR 私有依赖或目标机全局安装补齐。
