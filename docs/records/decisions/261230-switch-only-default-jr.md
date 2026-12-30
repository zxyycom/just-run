---
title: 受管 JR 切换和回退只更新默认引用
id: 261230-switch-only-default-jr
status: active
alignment: aligned
createdAt: 2026-12-30T07:45:59Z
purpose: 在共用入口切换默认版本，保留各项目、全局环境和共享服务的独立选择
background: 多版 JR 可以并存，联合改写全局绑定和短命令会让旧入口与查询看到不同版本
decision: 预览并确认后只替换默认引用，回退发布新修订；插件、链接和服务由各自的管理入口维护
tags:
  - environments
  - launcher
  - recovery
relations:
  - type: 修订
    target: 261230-switch-global-jr-by-affected-state
    summary: 保留预览和默认引用回退，将全局换绑、链接迁移与服务更新移出版本切换
---

## 目的

让同一个受管入口可以切换默认 JR，也可以退回上一个默认版本，同时保留项目和全局环境各自选定的工具。

## 背景

多版 JR 可以并存。同一版本可以使用不同的 `JR_HOME`，同一个 Home 也可以由不同版本的客户端访问。
把切换和换绑合并后，撤销一次切换还需要判断哪些文件已经被其他操作改过。
[安装交错实验](../investigations/261230-managed-switch-isolation.md)中，发行直链已经执行新版，查询却还读到旧绑定。
版本选择本身只需要一个默认引用，无须让安装操作与所有旧入口参与同一次提交。

## 决策

- 采用: 切换与回退只原子替换当前部署的默认引用，保留旧安装和上一个默认身份。回退按前值重新预览和确认，发布新修订，使旧确认失效。
- 按[受管选版规则](261230-select-trusted-jr-before-launch.md)只读比较指定项目和 Home，标明冲突、未知和未覆盖范围。在部署锁内重新核对安装、修订和预览依据。加入候选单独确认；回退默认版保留已加入的安装。
- 受管全局入口、按默认选版的调用和[明确跟随的短命令](261230-bind-links-to-global-dispatch.md)使用新默认版。按锁或范围选版的项目、固定入口和发行直链保留自己的选择。
- 用户按次选择 Home 和工作目录。插件换绑、旧链接重建由[安装管理](../../../plugins/install/docs/commands.md)分别处理，[共享服务](261219-anchor-shared-host-at-global-installation.md)继续从该 Home 的全局发行绑定取得宿主。
