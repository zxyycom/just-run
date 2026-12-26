# Tasks

先修正节点编辑，再验证真实管理操作和失败恢复。

## Readiness

- [x] 0.1 已从[四类调用路径](design.md#intended-change)确认替换分支，并用[首次 `use` 与内存渲染](../../docs/records/investigations/261226-manifest-field-loss.md#依赖路径)复现同一差异。

## Implementation

- [ ] 1.1 按操作编辑 YAML 标量或映射，保留附加字段、注释和开发选择；明确提示无法安全修改的来源。
- [ ] 1.2 复核重读、其他别名、清单与锁的保存顺序，更新依赖操作说明和相关兼容判断。

## Verification

- [ ] 2.1 对照等价路径、版本简写、对象、共享定义、显式删除和无变化分支，比较原文和解析结果。
- [ ] 2.2 在独立项目与 `JR_HOME` 中验证首次 `use`、重复启用、跨版本更新、删除、离线转换和写锁失败回退。
  补验[安装测试](../../tests/installation/install.test.ts)，运行 `bun run gate --scope installation --scope distribution`。
