# Tasks

按[推进顺序](../../docs/records/issue-drafts/261227-review-plugin-responsibilities.md#推进顺序)核对入口、收拢协议，分验本地、托管与交付。

## Readiness

- [ ] 0.1 对照 `separate-value-and-action-contracts` 的公开入口，核对四个动作的槽位、取消信号、报文与回执。找出客户端尚未承接的映射。
- [ ] 0.2 按[源码消费步骤](../../docs/development/setup.md#单独消费源码入口)核对导出、锁和链接，区分运行、类型检查与打包依赖。

## Implementation

- [ ] 1.1 复用 Service 客户端，只补缺失的连接筛选和报文映射。Events 保留 JR 取值和原动作位置。
  Service、共享依赖和锁的改动在 `scope-file-and-package-rules` 后合入。
- [ ] 1.2 只修实测的依赖和打包缺口。依赖变化时同步[入口依赖图](../../docs/architecture/dependencies.md)。
- [ ] 1.3 按[核心插件说明约定](../../docs/records/decisions/261227-describe-every-core-plugin.md)核对清单和 README，试跑最小用例。
  上报归 Events，授权、持久化与批次核对归 Service。各项勾选前完成[知识交接](../../docs/records/README.md#交付前反查)。

## Verification

- [ ] 2.1 [库外单独消费](../../tests/execution/independent-runtime.test.ts)：不提供 Service 和内核，同一观测序号只投一次。
  `after({at:11,delay:5}).nextAt` 为 16。仅显式选用缺失的触发器时报错。
- [ ] 2.2 补齐触发器，用[可控时钟](../../tests/service/events.test.ts)验证迟醒不漂移、`nextAt: null` 停检。
  本地回调不加载服务和准入队列；[按地址调用](../../tests/service/remote-client.test.ts)无需实例或 Service 包。
- [ ] 2.3 用回环替身断言 `emit` 只发一次 `/manage/event`，`observe` 发往 `/manage/observe`。逐字段对照设计，核对订阅请求未提前执行及四个动作的回执。
  采样失败或连接参数冲突时无管理请求；等待响应时取消，不报成功、不重发。
- [ ] 2.4 按[隔离要求](../../docs/testing/strategy.md#隔离与证据)运行 `node tests/service/events.integration.ts`。
  重复注册后首组观测跨重启只触发 19、17。越权返回 403，退订后无匹配规则返回 404。
  同序号的事件与观测各触发一次；另验同类重复上报不增批次。
  用[宿主测试](../../tests/hosting/host-triggers.test.ts)确认保存失败不派发，恢复原号只接续一次。
- [ ] 2.5 用 `bun run build <新目录>` 构建，给 2.4 的脚本传入该目录复跑。另在库外只用随版 CLI 和复制的 Events、Time 目录绑定调用，核对上报和只读 `after`。
- [ ] 2.6 运行 `node tests/service/embed-runtime.integration.ts` 核对独立包类型、事件与计时。运行 `bun run gate`，补验漏选及前序受影响用例。
  按源码、随版客户端、独立库分列命令、平台、结果与未验项，供主线组合验收。
