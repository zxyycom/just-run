---
title: 按交付内容确定安装包的运行环境要求
id: 261225-derive-installation-targets-from-artifacts
status: active
alignment: unaligned
createdAt: 2026-12-25T03:44:55Z
purpose: 让可移植的制品跨平台复用，同时在安装前识别依赖与目标环境的冲突
background: 制作机的系统和架构可能限制了本可复用的包，也不足以证明原生依赖能在目标机运行
decision: 按实际运行依赖、文件布局和作者声明判断兼容范围，已知冲突阻止安装，无法确认时保留目标限制
tags:
  - deployment
  - installation
  - project-delivery
relations: []
---

## 目的

让运行条件相同的目标机复用一份安装包，需要特定环境的包则在写入前说明不匹配的原因。

## 背景

用制作机的系统和 CPU 标记所有包，会把纯脚本和平台专用的原生模块同等对待。反过来，即使包中没有原生模块，按平台选择的依赖、随包程序或链接布局也可能限制它的适用范围。

[资源对照](../investigations/261227-review-delivery-and-execution-boundaries.md#25换个文件名安装条件为什么就变了)表明，文件名既不能证明文本依赖某个平台，也不能区分清单和同名样本。安装端只有 Node，无法重做打包时的模块导入分析。

## 决策

- 采用: 由打包方根据所交付的入口、运行依赖和文件布局确定目标要求。保留兼容的 Node.js 要求；系统、架构和原生模块接口等限制由实际内容决定。纯 JR 和应用遵循相同规则。
- 保留收集时确认、接收端无法从布局恢复的运行清单和包边界。同一路径兼作资源时仍检查运行约束。打包前确认随包安装器理解这些信息；仅改为本机格式仍可能让旧安装器把样本当成清单。
- 作者可补充可移植性声明。已知冲突优先于声明；仍无法确认可移植性时，只面向已确认的目标交付。[按功能另备的工具](261224-install-from-sources-or-one-archive.md)不限制整个安装包。
- 归档、[目录安装](../../../plugins/delivery/docs/directory.md)和[原地升级](261224-upgrade-managed-installations-in-place.md)沿用同一组要求，不能解包时允许跨平台，升级时又要求与制作机一致。跨平台验收用同一份制品在所声明的目标环境安装和运行。
