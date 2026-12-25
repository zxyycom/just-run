# Proposal

让其他项目直接组合 JR 使用的调试、测量工具。

## Why

临时目录、环境隔离和重复测量经常要重写，脚本中的仓库专属假设又妨碍其他项目复用。

## Outcome

使用方可在临时工作区运行回调或测量指定动作，JR 通过开发绑定使用相同工具。

## Scope

### Intended Change

抽取独占工作区和回调计时能力，保留具体测量输入、判断和仓库门禁策略在调用方。

### Resulting Impacts

不修改宿主环境，不隐式启动任意进程；开发绑定默认不进入用户发行。

## Success Criteria

核对正常、失败、重复和隔离清理，在独立项目与根开发入口复验。

## Affected Owners

[测量指南](../../docs/development/performance.md)、[测试策略](../../docs/testing/strategy.md)、[根项目](../../jr.yaml)。
