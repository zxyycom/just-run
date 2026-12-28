---
title: 用实际宿主版本核对选中路径的 JR 要求
id: 261228-check-runtime-against-active-host
status: active
alignment: aligned
createdAt: 2026-12-28T12:48:18Z
purpose: 让同一份项目锁在不同版本宿主上能诊断、能执行兼容入口，并在加载冲突入口前停止
background: 固定常量和目录版本不能代表本次宿主；读取整份锁时比较版本会让未选中的依赖阻塞调用
decision: 由宿主提供本次有效版本，自检和执行共用；读取时校验要求格式，选定路径后再精确比较，不猜测未知身份
tags:
  - compatibility
  - launcher
  - runtime
relations: []
---

## 目的

切换 JR 版本后，使用方仍可在同一份锁上查询冲突、运行兼容入口。已缓存的绑定也按本次宿主判断。

## 背景

[试构建与混合锁对照](../investigations/261227-trace-runtime-and-attachment-failures.md#谁提供运行中的-jr-版本)暴露了两个独立问题。
同一份源码能生成不同版本的 JR，固定常量只能代表其中一版。在读锁时逐项比较，又会让一个不兼容的依赖挡住排障和其他动作。

项目、被挂载的命令和 JR 各有自己的版本。访问服务的命令甚至可能与[实际执行动作的宿主](261219-anchor-shared-host-at-global-installation.md)不在同一进程。

## 决策

- 采用: 由启动入口提供本次 JR 版本，[自检](../../../plugins/launcher/README.md#检查运行环境)和执行共用。源码和普通安装包读宿主清单，单文件读自身的根发布方。服务以执行动作的进程为准。
- 读取 [`runtime`](../../composition/manifest.md#核对-jr-宿主版本) 时检查精确版本格式，保留锁的来源与完整性验证。查询展示各自的要求。
- 加载实现前，沿[选中路径](261218-resolve-only-required-bindings.md)核对使用方、挂载或转导经过的声明及提供方。安装发行件时，选中的是整个待交付的依赖树。
- 只要路径上有要求，宿主版本就必须已知且完全匹配。没有要求的调用和只读查询在宿主版本未知时仍可用。
