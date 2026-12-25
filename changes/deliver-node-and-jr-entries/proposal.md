# Proposal

按入口交付项目的实施计划。

## Why

构建插件把命令和动作列表当作包的全部入口，普通 Node 库只能另写脚本。

## Outcome

使用者能通过同一个构建动作得到只含 Node 入口、只含 JR 入口或同时公开两者的包。

## Scope

### Intended Change

复用 pack、pnpm 选文件及版本规则，按 package.json 的 exports 识别模块，生成 ESM 与类型；JR 清单只负责 JR 入口。

### Resulting Impacts

命令行保留作者请求，项目显式选入口时同步裁剪制品清单。构建者可用模块 API，类型工具按需定位。

## Success Criteria

普通库离开作者目录后可导入和检查类型；混合包还能改挂动作；错误入口不留下制品。

## Affected Owners

plugins/build、交付用法与分发测试。
