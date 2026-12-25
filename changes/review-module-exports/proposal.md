# Proposal

区分目录越界与模块入口证据的实施计划。

## Why

仅知道文件在目录外或包名已声明，无法判断调用方是否借用了其他项目的内部实现。

## Outcome

审阅者可以区分已有公开入口证据、疑似内部引用和证据不足的情况。

## Scope

### Intended Change

复用 project-review 及导入分析回调，补充静态线索。

### Resulting Impacts

报告是审阅建议，保留原有目录外记录和阶段信息；不执行被查代码。

## Success Criteria

有声明与缺失声明、公开入口与未导出模块、无法静态确认的情况有可区分的结果。

## Affected Owners

plugins/project-review、导入分析回调与 tests/projects 中的审阅用例。
