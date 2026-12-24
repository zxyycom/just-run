# Tasks

先核对交付边界，再实现并从调用项目验收。

## Readiness

- [x] 0.1 核对三个目标的输出约束、自举请求和发布输入，区分绑定别名和 Node 包名。

## Implementation

- [x] 1.1 实现结构化构建动作和命令预设，校验目标、入口和冲突选项。
- [x] 1.2 按选择生成独立命令、插件包和离线应用，返回实际输出与依赖信息，补齐使用示例。

## Verification

- [x] 2.1 验收缺件默认失败、显式省略和必需路径冲突，移走源码对比完整与精简命令。
- [x] 2.2 实测部分入口与两种库来源、消费方按锁取件和冲突不改锁，核对错误停止和自定义请求次数。
- [x] 2.3 复核相关回归检查与长期决策，记录验证条件、证据和未覆盖范围。

## Evidence

Linux x86_64，Node 26.8.2、Bun 1.4.4、pnpm 11.9.0。隔离用户目录与 `JR_HOME`，使用本地依赖。`bun run gate --all` 12/12 通过，七文件 `node --test` 专项 65/65 通过，`bun run decision check` 通过。未验证 Windows 或真实双机。

- `node tests/distribution/artifact-build.integration.ts`、`build-composition`、`build`、`root-manifest`、`release` 同目录联验通过。默认独立构建遇缺件失败；同源必需路径阻止省略，未选坏入口不挡构建。三个 CLI 预设各分派一次，动作不再次分派。
- 用发行版执行[示例请求](../../docs/distribution/build.md#在请求中选择构建目标)，一次 `global-jr run variants.yaml` 生成两个目录。移走源码后完整版刷新得到 `remote`，精简版查询得到 `local`、刷新报缺包。核对报告中实际入口、资源与两种绑定选择。
- `package-policy`、`plugin-package` 和 `ignored-optional-delivery` 联验通过。移走作者目录后按实际值区分内联和外置库；拒绝同名异版换源和丢失挂载实现。离线选择与锁冲突时无输出且原锁不变，仅开发依赖不能冒充按锁省略。`project-delivery` 在同机两处安装、启动并升级。
- 按[交付决策](../../docs/records/decisions/261224-select-optional-bindings-at-build-time.md)核对三类目标。[插件包](../../docs/distribution/package.md)只裁剪根项目，子项目完整交付；间接转导的回调目标在打包时仍须可解析。动态拼接目标由作者显式选入。
