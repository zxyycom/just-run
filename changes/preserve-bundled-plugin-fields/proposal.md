# Proposal

让 JR 随版工具和客户端的动作保留源码中的说明、示例与扩展数据。

## Why

[随版对照](../../docs/records/investigations/261226-manifest-field-loss.md#随版说明)发现两条生成路径都会丢弃新增字段。`time.after` 依靠顶层说明回退，安装版列表和详情都丢了这段说明。

## Outcome

同一动作在源码与随版清单中的描述一致，模块、资源和版本指向实际制品。

## Scope

### Intended Change

调整 `bundledActions` 和 `toolActions` 对源清单的转换，保留交付选择之外的数据。

### Resulting Impacts

维持服务动作子集、客户端资源和管理工具共享模块的既有布局。可独立于发行锁改动实施。

## Success Criteria

- `show` 列表与点查都能看到继承的说明。自有说明优先，点查可读全部示例。
- 两个生成器都保留自定义嵌套值，未选命令、开发绑定与源码路径不进入运行配置。
- 脱离仓库后仍能查询和调用选中动作。

## Affected Owners

[随版资源](../../scripts/resources.ts)、[工具动作](../../scripts/tool-actions.ts)、[构建组合](../../plugins/build/docs/composition.md) 和[随版资料](../../docs/development/documentation.md#准备随版资料)。
