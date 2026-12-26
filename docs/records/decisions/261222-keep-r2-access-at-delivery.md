---
title: 把 R2 凭据和临时读链接留在受信端
id: 261222-keep-r2-access-at-delivery
status: active
alignment: aligned
createdAt: 2026-12-22T14:25:23Z
purpose: 让跨任务交接的对象回执与实际读取权限分开
background: 托管结果可能长期保存，临时链接可直接读对象，凭据来源又因环境而异
decision: 执行方提供凭据，JR 动作只交接统计或回执，受信发送端在交付时签发链接
tags:
  - credentials
  - object-store
  - r2
relations: []
---

## 目的

让受信发送端决定何时把读取权限交给谁。其他步骤只需知道准备了哪些对象。

## 背景

签名链接在有效期内等同于读取权限。提前放进托管结果会扩大可见范围，等到真正发送时又可能已经过期。至于签名凭据，有的环境使用系统钥匙串，有的由调用进程直接提供。让对象存储插件接管保管方式，会把部署选择变成每次调用的运行依赖。

## 决策

- 采用: 由执行方取得和保管凭据。受信 Node 调用方可直接传入，CLI 和 JR 动作从[执行环境](../../../plugins/extensions/object-store/README.md#选择存储配置)按需取用。插件只在联网或签名时需要凭据，不把密钥写入项目、回执或日志。
- [JR 动作](../../../plugins/extensions/object-store/docs/integration.md#传递原件和引用)只返回统计或对象回执。授权向 JR 服务传附件与授权向 R2 上传是两个决定。
- 由[受信发送端](../../../plugins/extensions/object-store/docs/integration.md#在受信-node-进程内出链)核准接收方，在交付时签发临时读链接。回执可用于复查对象，不能单独换取读取权限。
