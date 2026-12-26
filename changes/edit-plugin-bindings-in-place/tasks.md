# Tasks

先修正节点编辑，再验证真实管理操作和失败恢复。

## Readiness

- [x] 0.1 已从[四类调用路径](design.md#intended-change)确认替换分支，并用[首次 `use` 与内存渲染](../../docs/records/investigations/261226-manifest-field-loss.md#依赖路径)复现同一差异。

## Implementation

- [x] 1.1 按操作编辑 YAML 标量或映射，保留附加字段、注释和开发选择；明确提示无法安全修改的来源。
- [x] 1.2 复核重读、其他别名、清单与锁的保存顺序，更新依赖操作说明和相关兼容判断。

## Verification

- [x] 2.1 对照等价路径、版本简写、对象、共享定义、显式删除和无变化分支，比较原文和解析结果。
- [x] 2.2 在独立项目与 `JR_HOME` 中验证首次 `use`、重复启用、跨版本更新、删除、离线转换和写锁失败回退。
  补验[安装测试](../../tests/installation/install.test.ts)，运行 `bun run gate --scope installation --scope distribution`。

## 验收记录

- Linux x86_64，Node 26.8.2，Bun 1.4.4。隔离 `HOME` 与 `JR_HOME` 对照首次与重复启用、版本变更、增删、离线选入和排除。安装、包管理与交付 47 项定向测试通过。
- 注入写锁失败后原声明逐字恢复；发生并发修改时保留新内容并报告冲突。专用选源语法与保存顺序未变，沿用[组合取值约定](../../docs/records/decisions/261225-locate-plugin-inputs-by-convention.md)。
- 初次门禁暴露离线打包测试依赖对象被压成字符串。改用带嵌套配置的绑定核对改写后的模块路径、配置和制品，移走原发行清单后仍可打包。
- 隔离重跑 `bun run gate --scope installation --scope distribution`，所选 8 项通过。
