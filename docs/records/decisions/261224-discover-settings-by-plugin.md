---
title: 按插件声明发现设置
id: 261224-discover-settings-by-plugin
status: active
alignment: aligned
createdAt: 2026-12-24T09:32:07Z
purpose: 插件只提供动作时也能管理设置，增删或改挂命令不改变设置的归属
background: 从命令列表找设置会漏掉没有命令的插件，还会把同一个插件的多个命令列为多份设置
decision: 按选定环境中插件的声明发现设置，命令挂载名只用于定位提供方，管理与共用字段使用同一组声明
tags:
  - discovery
  - plugins
  - settings
relations: []
---

## 目的

让作者声明一次设置，用户就能为这个插件填写、查看和撤销配置。只提供动作的插件也能参与[字段共用](261224-share-settings-by-field.md)。

## 背景

[设置声明](../../composition/manifest.md#公开入口与依赖)属于提供方项目。假设一个图片插件只提供缩放动作，后来又为同一动作增加两条命令。若从命令枚举设置，用户起初找不到插件，后来又看到两份。实现和设置都没变，能管理的字段却取决于作者如何包装命令。

## 决策

- 采用: 按[选定环境](261217-select-command-environments-explicitly.md)中插件的声明和实际选中的版本发现设置。是否导出 CLI、导出几条命令，都不决定该插件能否管理设置。
- 用稳定的 `settings.id` 标识设置。挂载名可以帮助用户定位提供方。同一份声明的多个入口只列一次；不同来源或版本不能仅按同名合并，目标不唯一时先消除歧义再写入。
- 列表、单插件管理和共用字段使用同一套发现规则。按[清单与制品](261217-describe-projects-through-manifests.md)读声明，查询无需运行插件业务代码或取得凭据。
