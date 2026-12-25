# Design

让其他项目直接组合 JR 使用的调试、测量工具。

## Context

临时目录、环境隔离和重复测量经常要重写，脚本中的仓库专属假设又妨碍其他项目复用。

## Goals / Non-Goals

抽取独占工作区和回调计时能力，保留具体测量输入、判断和仓库门禁策略在调用方。

## Decisions

### Intended Change

普通函数与 JR 回调共用实现，临时目录由创建者清理，调用方决定如何使用子进程环境。用实际场景检验接口。

### Resulting Impacts

不修改宿主环境，不隐式启动任意进程；开发绑定默认不进入用户发行。

## Risks / Trade-offs

隔离目录不是权限沙箱。计时受输入和机器影响，不把耗时固定为门禁阈值。

## Open Questions

无。

## Implementation Observations

- 仓库保留测量输入、阈值判断和启动命令。通用的临时环境和计时交给[开发探针](../../plugins/development-probes/README.md)，由普通开发绑定接入。
- Linux x64、Node 26.8.2、Bun 1.4.4：`bun run measure:startup` 在三个不同工作区完成启动自检，返回三次计时的摘要。
  在隔离项目安装独立制品、断开源码与本地发行源后，回调收到可用目录，结束后目录已清理，计时顺序为 0、1。
- `node --test tests/projects/development-probes.test.ts` 覆盖成功、失败清理、异常停止和计时。Node 24.18.0 复测通过。
  `bun run gate --all --plugin magpie --plugin mihomo --plugin system-one` 通过 14/14。没有把实测耗时作为性能承诺。
