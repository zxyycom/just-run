---
title: 统一插件识别来源，按需列依赖、查入口和搜索
id: 261227-search-local-plugins-and-entries
status: active
alignment: unaligned
createdAt: 2026-12-27T11:23:10Z
purpose: 让使用者从依赖、搜索结果和入口详情追溯到同一个插件及版本
background: 从公开入口反推插件会漏掉模块库，各自选择环境又可能把同一别名指向不同版本
decision: 从选定环境的清单和绑定识别插件，各入口按需读取，搜索默认同查插件、公开动作和根命令
tags:
  - discovery
  - environments
  - plugins
relations: []
---

## 目的

在同一环境和选版条件下，列依赖、查入口、搜索和读说明时，同一个别名都指向同一个插件版本。只有模块的插件也能被找到。

## 背景

把 [Paths](../../../plugins/paths/jr.yaml) 绑定为 `paths` 后，`deps paths` 能找到这个库及其说明，`show --from paths` 却会得到空列表。它可以检查路径、计算文件指纹，只是没有公开动作或根命令。入口列表不能用来判定插件是否存在。

同一别名在项目和全局可能指向不同版本。搜索与点查各自另找插件时，读到的说明就可能属于另一版。

## 决策

- 采用: 从选定环境的 [`jr.yaml`](261217-describe-projects-through-manifests.md) 和其中的插件绑定识别提供方。全局环境是默认来源；[启动时选中的项目](261217-select-command-environments-explicitly.md)是当前来源；显式指定项目目录时以该目录为准。指定目标无效时报错。
- 同一绑定复用 [Sources](../../../plugins/sources/README.md) 定位源码清单、包内清单或本地发行版本，保留别名、实际清单和版本。各入口[按需定位](261218-resolve-only-required-bindings.md)：列依赖看直接绑定，查入口看公开声明，[发现设置](261224-discover-settings-by-plugin.md)看提供方的设置声明，读说明看所选版本。点查一个插件时无需先枚举全部插件。
- 搜索在本层和本地可解析的[直接依赖](261226-expose-only-declared-entries.md)中，默认同查插件、公开动作和根命令，可显式限定种类。按候选自身的名称和描述筛选，保留种类和所属插件。[只有模块的插件](261227-describe-every-core-plugin.md)也能命中。
- 普通搜索没有命中就返回空结果，不更换环境或联网。联网刷新和试查远端发行源需要另行显式发起。
