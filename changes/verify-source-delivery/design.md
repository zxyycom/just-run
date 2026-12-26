# Design

以接收端拿到的文件为准，按来源声明选择验收路径。

## Context

[插件组合](../rebuild-jr-from-independent-plugins/resources/composition-cases.md)区分入口可用和独立供应。原仓库的 Magpie、Mihomo 有三个 Node 键只在制包后可加载。

## Goals / Non-Goals

验证实际供应的入口和适用的锁，保留受管文件边界。不要求每个函数独立发包，不推送、联网发布、切换真实服务或覆盖安装。

## Decisions

### Intended Change

按[构建指南](../../docs/development/build.md)选择本地发行、混合插件包和单文件离线安装场景。提供方只发整包时按整包核对；另发库时用新的消费目录验证。目标目录、来源和缓存分别隔离。

### Resulting Impacts

开发测量以源码为对象，不能把用动态路径启动子进程的场景当作自足单文件。确认这些场景的独立复跑方法和适用的交付方式。

先核对同版身份、可选依赖与资源，再移开来源。用空 PATH 的接收端测试[目录安装](../../docs/installation/directory.md)；显式升级只改受管件，失败后要能从旧路径调用。

## Risks / Trade-offs

离线缓存只给打包方。只验证安装命令退出码会漏掉错误选版和外部链接；需检查内容、结果及失败后的目录。隔离同机复验不替代现场切换。

## Open Questions

无待决产品问题；外部工具和跨平台现场按[测试策略](../../docs/testing/strategy.md)单列。
