---
title: 按证据提示项目的目录外依赖
id: 261225-review-boundaries-by-evidence
status: active
alignment: aligned
createdAt: 2026-12-25T07:46:02Z
purpose: 让项目在离开仓库之前能发现依赖，不把合理联调当成错误
background: 清单不能列出实现的所有依赖，而构建报告也不能说明任意运行时文件访问
decision: 从项目清单定位声明，按需补查导入，分别报告越界、包声明缺口与未知项，用隔离消费验证交付
tags:
  - development
  - project-delivery
  - project-manifest
relations: []
---

## 目的

插件作者在组合、联调和交付时，都能查到项目在哪里依赖了当前目录之外的内容，并判断换个环境需要准备什么。

## 背景

只查插件绑定会漏掉资源生成器和实现中的导入。反过来，[示例](../../../examples/media/jr.yaml)直接绑定同仓项目，
属于有意的源码组合。仅因引用越出清单目录就拒绝运行，会让正常的开发方式失效。

一次构建也无法证明所有分支的依赖。例如，运行时接收的文件名只有在调用时才知道。

## 决策

- 采用: 从受查项目自己的[清单](261217-describe-projects-through-manifests.md)出发，分别呈现声明引用和显式分析得到的模块导入。
  报告提供来源、目标和使用阶段。区分确定的目录外引用、当前包缺少的依赖声明，以及证据不足的未知项。
- 审阅只作提示。使用方决定是否保留跨项目组合；构建和打包按[所选交付方式](261218-preserve-composition-in-plugin-packages.md)执行必要检查。
  可移植性仍用脱离作者目录后的真实消费验证。
- [审阅动作](../../../plugins/extensions/project-review/README.md)可由其他项目独立选用。JR 用[开发绑定](261225-scope-dev-plugins-to-delivery.md)接入，
  仓库选测和发布策略留在根项目。
