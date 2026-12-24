# Tasks

先核对交付边界，再实现并从调用项目验收。

## Readiness

- [x] 0.1 确认回调预检的适用位置、提供方解析边界、预览和托管身份约束。

## Implementation

- [x] 1.1 区分可选包未安装与坏引用，在发现、展开、执行和设置发现中保留正确的来源。
- [x] 1.2 让调用分支报出具体目标，保留直接依赖和占位校验，明确预览与托管边界，更新说明。

## Verification

- [x] 2.1 本地和改挂入口对照缺席、同名、损坏和已安装，核对预览、调用次数和错误。
- [x] 2.2 从同一包分别安装与省略可选依赖，移走作者目录复验查询、刷新和设置发现。
- [x] 2.3 复核相关回归检查与长期决策，记录验证条件、证据和未覆盖范围。

## Evidence

Linux x86_64，Node 26.8.2、Bun 1.4.4、pnpm 11.9.0。隔离用户目录与 `JR_HOME`，使用本地依赖。`bun run gate --all` 12/12 通过，七文件 `node --test` 专项 65/65 通过，`bun run decision check` 通过。未验证 Windows 或真实双机。

- `node --test tests/projects/optional-package.test.ts` 随七文件专项运行。缺席的回调可预览并标出未验证目标；混合直接调用、错误占位、损坏安装和托管接入仍拒绝。验证多层公开转导与私有边界，普通 Node 对等依赖仍能解析。
- `node tests/distribution/optional-plugin.integration.ts` 与 `package-policy.integration.ts` 通过。移走作者目录，将同一包改挂给两个项目：均能检查、查询与发现其余设置；按锁省略方刷新报别名与包名，不借用消费方的同名包。安装方普通查询调用刷新零次，显式刷新一次。
- 按[延后诊断决策](../../docs/records/decisions/261224-defer-absent-optional-callbacks.md)同步[回调契约](../../docs/plugins/binding.md#回调参数)和[清单](../../docs/projects/manifest.md#公开入口与依赖)。验证使用离线合成包，未更新远端 Issue。
