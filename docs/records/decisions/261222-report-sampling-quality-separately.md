---
title: 系统监控分别报告动作完成与采集质量
id: 261222-report-sampling-quality-separately
status: active
alignment: aligned
createdAt: 2026-12-22T14:25:23Z
purpose: 让使用方判断哪些测量可用，识别间歇故障与漏采
background: 动作能正常结束，但某个来源可能缺席或在中途丢行
decision: System Monitor 分别保留动作结果、启用来源的采集质量和缺口证据
tags:
  - plugins
  - system-monitor
relations: []
---

## 目的

让使用方知道一段采样能支持哪些判断，避免把缺测当成设备空闲。

## 背景

GPU 采集进程可能中途退出又恢复，主机采样仍可继续。只看最后一次读数会漏掉中途的断档；把整次采集判成失败，又会让使用方放弃仍然可用的主机记录。

## 决策

- 采用: JR 的任务状态说明动作是否完成；System Monitor 对连续采集独立报告[采集质量](../../../plugins/extensions/system-monitor/README.md#判断采集健康)。按启用的来源判断可用性，区分未启用、没有读数和读数为零。
- 恢复采样后仍保留此前的故障、漏采与丢行证据。即使整体采集完整，单个指标也可能缺值。使用方按所需时段和指标判断数据是否可用。
