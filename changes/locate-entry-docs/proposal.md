# Proposal

本计划让读者从插件、动作或命令详情直达所选版本的本机用法。

## Why

[现有阅读入口](../../plugins/declarations/README.md#阅读入口)只定位插件首页。即使知道要查哪一节，源码中的页名也可能在交付时改变；打开同名文件不能证明读到的是这一版。

## Outcome

点查 `systemSeries` 时，若本版把 `docs/integration.md` 交付为 `guide.md`，结果指向本版的 `guide.md#用只读短序列绘图`；漏交时能看出缺页，不会打开插件首页或另一版。

## Scope

### Intended Change

插件、公开动作、命令及其节点各可声明一个本地 `docs` 链接。通过现有资源交付和详情查询定位文件，只有插件省略时沿用 README。搜索、能力匹配、示例和帮助生成另行处理。

### Resulting Impacts

兼容名为 `docs` 的子命令；让包清单、独立命令、发行清单、锁和安装副本携带同一映射。保留旧制品的可读性、旧锁身份和无关扩展字段。

## Success Criteria

- 源码、包、移位后的独立命令和按锁恢复的安装版均返回所选声明的实际文件与原章节。切版、挂载或别名不串页。
- 能区分未声明、已知漏交、旧版信息不足和校验失败。同名生成物不冒充源文件，查询不执行生成器或业务代码。
- 简写组中的 `docs` 仍可调用；显式组链接与 `commands.docs` 可共存。列表不增加文档探测。

## Affected Owners

[清单约定](../../docs/composition/manifest.md)、[命令树](../../plugins/cli/README.md)、[资源交付](../../plugins/build/docs/resources.md)、[发行与锁](../../plugins/sources/README.md)、[安装恢复](../../plugins/install/docs/releases.md)、[声明详情](../../plugins/declarations/README.md)和[管理查询](../../plugins/manager/docs/query.md)。
