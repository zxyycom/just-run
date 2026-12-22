---
title: 在日常工作中记录长期取舍，交付前核对遗漏
id: 261222-maintain-decisions-when-choices-are-made
status: active
alignment: aligned
createdAt: 2026-12-22T14:53:02Z
purpose: 让下一位维护者不靠对话和已结项计划也能恢复采用理由
background: 只在 Change 结项时检查会漏掉日常讨论和直接改动，索引一致也发现不了缺失的判断
decision: 形成长期决定时自主记录理由，交付前对照讨论和实际改动核对遗漏与落地情况
tags:
  - decision-records
  - development
  - just-run
relations: []
---

## 目的

让后来接手的人能判断一项限制为什么存在、什么条件改变后值得重议，即使当时没有立项，或实施计划已经结项。

## 背景

移除 Generate 没有单独立项。旧决策归档后，一度无法从正式记录查到[为什么改用普通动作](261222-compose-generation-in-caller-projects.md)。另一次，[调用共享](261215-share-calls-by-explicit-key.md)已被后续设计引用，却仍是候选。索引检查能核对已有记录的一致性，发现不了这两种遗漏。

## 决策

- 采用: Agent 在讨论、评审和实施中自主记录已形成的长期取舍，交付前再对照讨论和实际改动反查。这样既能保留选择当时的理由，也能发现实施中改变的决定。
- JR 的[项目知识维护](../../development/knowledge-maintenance.md)规定何时记录、内容放在哪里。[Decision Records](../../../.agents/skills/decision-records/SKILL.md) 负责判断标准和维护操作。
