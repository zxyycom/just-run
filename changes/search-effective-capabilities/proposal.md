# Proposal

把按需求找工具做成 JR 主线的只读动作，供请求、Node 和终端共同使用。

## Why

[两个画室](../../docs/records/issue-drafts/261226-search-by-need.md)借用同一个动作，却只有一个承诺在 4K 下接收 12 张图。用户还没有完整请求，也未必知道工具名。

## Outcome

给出已有条件，就能查到当前环境中符合声明的多个入口，看到各自的匹配依据，再分别查契约、示例和同版文档。

## Scope

### Intended Change

由 Manager 提供普通 `search` 动作和终端入口。按可见范围关联生效配置，对同一组声明叠加条件，返回可复查的候选。

### Resulting Impacts

随主线交付管理动作、示例和用法。核对直接依赖、多别名、临时选版和部分制品。按候选点查时，在读取契约前核对搜索时的项目和入口版本，避免取错资料。
搜索只读，安装、执行和实际参数校验仍由原入口负责。

## Success Criteria

- 默认只返回明确命中；可单查未知或查看全部。交换条件顺序或分次叠加，结果与一次查询相同。
- 按普通配置补充、覆盖、移除后，结果与直接传入相同生效值一致，别名之间互不影响。
- 搜索不读取候选动作的内联或外置 Schema。每项候选都能分别查全部示例和文档状态。
- 相同环境、版本和配置下，源码、随版、发行安装和空缓存恢复得到相同的可见候选和判断。

## Affected Owners

[Manager 的动作与命令](../../plugins/manager/jr.yaml)、[管理查询](../../plugins/manager/docs/query.md)、[声明与文档定位](../../plugins/declarations/README.md)、[随版工具](../../scripts/tool-actions.ts)和[根命令装配](../../jr.yaml)。
