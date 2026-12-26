---
title: 在线安装与单包离线安装共用目录布局
id: 261224-install-from-sources-or-one-archive
status: active
alignment: unaligned
createdAt: 2026-12-24T10:04:04Z
purpose: 给定同一目标和版本，在有网和离线机器上获得相同的安装布局与运行入口
background: 项目可以同时依赖 JR 发行制品和 pnpm 包，离线机器只有兼容的 Node，不能再还原包源或缓存
decision: 用独立 Node 入口安装到指定目录，在线按 JR 发行清单和 pnpm 声明准备依赖，离线从一个压缩包取得全部受管文件
tags:
  - deployment
  - installation
  - project-delivery
relations: []
---

## 目的

让用户指定安装位置。相同版本的 JR 或应用安装完成后，使用方式与文件从哪里取得无关。

## 背景

仅提供 JR 发行源不能满足普通 Node 依赖。仅提供锁或预取缓存，又会要求离线机器准备包管理器、配置源和恢复链接。既然打包端能取得全部运行文件，就应由它准备好目标平台的依赖。

## 决策

- 采用: 目标目录就是安装根。单装 JR 时直接放置 JR 入口、默认插件和随版资源；安装应用时按[应用布局](261224-separate-jr-and-project-dependencies.md)分开 JR 和业务项目。[全局启用、命令链接和 PATH 设置](../../../plugins/install/docs/commands.md)另行选择。
- 在线安装和离线打包都按声明准备文件：JR 及发行依赖取自发行源，普通 Node 包由 [pnpm](261218-delegate-node-dependencies-to-pnpm.md) 从配置的包源或本地来源获取。项目已有锁时按各自的锁恢复。
- 安装入口是能由兼容的 Node.js 直接运行的轻量脚本，首次安装无需已有 JR。离线交付用一个指定的压缩包带齐安装入口和全部受管文件。缺件、损坏或平台不匹配时停止，不调用 pnpm、联网或借用本机缓存。现场凭据由使用者另行提供。
- Python、FFmpeg 等是特定功能的外部环境要求，只在线另行准备。它们不属于 JR 安装所需的强依赖，也不因缺失而阻止打包或安装。插件说明哪些功能需要它们，调用相应功能时再检查。离线安装不会为此联网。
