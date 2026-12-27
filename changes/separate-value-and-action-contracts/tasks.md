# Tasks

按[推进顺序](../../docs/records/issue-drafts/261227-review-plugin-responsibilities.md#推进顺序)稳定值与槽位导出，验收后再统一本地输入识别。

## Readiness

各项勾选前完成相应验证和[知识交接](../../docs/records/README.md#交付前反查)。

- [ ] 0.1 对照核心插件说明和[加载基线](design.md#context)，清点包导出、值与类型导入、转导及相对引用。
  复现多余加载，核对生产依赖、可选 peer、引导和声明输入，选定复用入口。

## Implementation

- [ ] 1.1 提取值与指针，迁移 `/json`、`/slots` 和只用值的调用方，保留旧导出。更新引导及两份夹具，未安装根依赖时能读开发清单，错误名称在安装前失败。
- [ ] 1.2 分开导出检查与选项读取，覆盖 Actions `/bind`、Local `loadModule`、清单和 Runtime 装配。
  同一导出动作的 `schema: {type: invalid}` 经 `parseAction` 可读，`findAction` 才报编译失败。
- [ ] 1.3 让基础 Schema 改用值工具，任务与回调检查留在预检。复核 DSL、Settings、Execution、构建、安装及服务调用点。
- [ ] 1.4 补齐 Runtime 和 Settings 的声明输入，检查内联结果。
  按[核心说明约定](../../docs/records/decisions/261227-describe-every-core-plugin.md)核对受影响插件的 `jr.yaml` 名称与简述。
  README 给出前提、真实入口和最小示例。保留只读 `match`，不为说明增设动作。

## Verification

- [ ] 2.1 在[仓库外按声明恢复](../../docs/development/setup.md#单独消费源码入口)，核对链接目标。
  每例用新进程，导入前拦截加载，解除后复跑对照：
  - 在 [Capabilities](../../tests/installation/manager-independent.test.ts) 等用例阻断模型，导入 `compose` 应失败。
    值判断、JSON 复制、槽位识别、匹配、DSL 展开、Settings 声明和基础校验仍成功。
  - 在 [Actions](../../tests/projects/actions-independent.test.ts) 等用例阻断槽位解析，带槽位预检应失败。
    已有选项的绑定和基础校验仍成功。[DSL 读文档](../../tests/execution/document.test.ts)仍不加载 Contracts。
- [ ] 2.2 对照 `a/b~c` 与 `#/a~1b~0c`；非法 `~2` 和错误百分号编码保留位置。拒绝稀疏数组和非有限数，摘要忽略对象键序、保留数组顺序。
  复跑 [匹配](../../tests/installation/matching.test.ts)与[搜索](../../tests/installation/search.test.ts)。
  4K 上限 6 与 2K 上限 14 不能拼成 4K 12 张；4K 6 张命中，无冲突但缺信息为未知。函数、只读动作与搜索的逐组依据一致。
- [ ] 2.3 扩展[分步绑定](../../tests/projects/independent-command.test.ts)：默认导出保留钩子，具名导出不继承，错误钩子或缺成员指明位置。
  仅 `callAction` 需 Execution。用组合调用和[托管接续](../../tests/hosting/host-bindings.test.ts)验证 `compose` 身份。
  直接预检缺席的可选包，按旧导入核对 `error instanceof OptionalPackageMissing`。
- [ ] 2.4 复跑[输入](../../tests/execution/schema-inputs.test.ts)和[可选包](../../tests/projects/optional-package.test.ts)。
  已知错误定位到 `#/variants/bad/mode`；未取用不求键、不执行，取用时拒绝错误结果。待定分支不得掩盖独立联合约束。
  回调只收空对象占位；缺席可选回调的预检警告去重，取用时校验双方契约或报缺包。
- [ ] 2.5 对旧入口和调整后的导出做严格 TS 检查与 Node 调用，覆盖 `Json`、`Binding`、`Context[typeof compose]` 和 Schema 的 `Contract`。
  按[程序接口验收](../../docs/testing/runtime.md#打包和消费-node-库)运行 Runtime 包外与 Settings 包测试。

  对[独占的新构建](../../docs/development/build.md)运行 `node tests/distribution/tool-actions.integration.ts <完整构建目录>`。
  确认只带 CLI 和 Capabilities 也能调用 `match`。

- [ ] 2.6 运行 `bun run gate`，按[测试策略](../../docs/testing/strategy.md#选择检查)补验漏选领域，特别核对只改 Schema 时的选测。
  复试 README，按变化同步[入口依赖图](../../docs/architecture/dependencies.md)和验证指引。分列类型、加载、源码恢复与制品证据。
