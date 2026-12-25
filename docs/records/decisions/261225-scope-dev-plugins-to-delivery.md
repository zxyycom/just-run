---
title: 开发插件只改变默认交付选择
id: 261225-scope-dev-plugins-to-delivery
status: active
alignment: unaligned
createdAt: 2026-12-25T06:26:20Z
purpose: 同一工具在项目内按普通插件安装和调用，交付时由构建者决定是否带上
background: 把开发依赖限于作者命令，会让同一工具换个声明位置就失去普通调用和发行源恢复能力
decision: 开发依赖和普通依赖共用绑定、安装、运行与公开规则，开发依赖默认不交付，可显式选入
tags:
  - dependency-management
  - plugins
  - project-delivery
relations: []
---

## 目的

同一个文档审阅插件，JR 仓库用它检查自己的说明，文档服务用它处理用户提交的项目。两边都能按名称安装、锁定版本、查询和调用，只在制作交付物时作不同选择。

## 背景

开发用途由使用项目决定。把它单列成 `devPlugins` 容易把交付偏好误解成“仅作者命令可见”。如果安装器也跳过它，新检出的项目即使恢复了依赖，作者命令仍可能无法执行。

## 决策

- 采用: 使用方在 `plugins` 中为某个绑定写 `dev: true`，表示交付时默认排除，构建者可以显式选入。标记只属于这次绑定，同一个插件在别处可以正常随版交付。
- 所有绑定共用别名、来源解析、安装、选版、查询和调用规则。发行源依赖按[项目锁](261216-version-command-and-action-exports-together.md)恢复，包依赖由 [pnpm](261218-delegate-node-dependencies-to-pnpm.md) 管理。
- 公开范围由[项目导出](261217-describe-projects-through-manifests.md)决定；选入插件和交付作者命令是两件事。运行时能否缺席仍看[可选绑定](261224-select-optional-bindings-at-build-time.md)。
- [仓库开发清单](261224-scope-plugin-development-dependencies.md)选择主线准备和验证的项目。它与单个项目交付哪些依赖无关。
