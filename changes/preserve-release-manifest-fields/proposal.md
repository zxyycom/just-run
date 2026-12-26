# Proposal

让使用方在首装和按锁恢复后，读到作者随同一版本交付的清单数据。

## Why

[独立构建、写发行清单和读锁](../../docs/records/investigations/261226-manifest-field-loss.md#构建发行和读锁)都会漏掉陌生字段。只修一段，后面的转换仍会丢失数据。

## Outcome

交付目标决定哪些入口和文件进入制品。保留下来的对象默认保留原字段，旧锁仍命中原缓存。

## Scope

### Intended Change

调整全量与部分构建、发行索引和版本清单、锁的读写与缓存物化。

### Resulting Impacts

核对插件包和离线快照的独立转换规则，以及使用方首次安装、递归依赖和空缓存恢复。
从源码展开到制品回填，命令目标旁的扩展值不得当作引用或脚本路径。合并本地命令和整组挂载时，仍按合并后的公开名选择入口。
复验 `preserve-bundled-plugin-fields` 交付的设置能在源目录移开后读取。

## Success Criteria

- 顶层、自定义导出组和选中入口的扩展值都能往返，包括空值、数组顺序和嵌套的 `commands`。
- 目标排除的绑定与入口保持不可见，模块和文档能在交付目录定位。
- 同名用户数据不改变锁的来源和平台。旧缓存可复用，同版内容变化、越界路径和制品损坏仍报错。

## Affected Owners

[Build](../../plugins/build/docs/artifacts.md)、[Sources](../../plugins/sources/README.md)、[Install](../../plugins/install/docs/releases.md) 和 [Delivery](../../plugins/delivery/README.md)。
