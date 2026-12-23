# 只读查询 Decision 0.2.8

按[源码运行说明](../../docs/development/guide.md#从本仓运行)准备 Just Run，另备 `decision-records` 0.2.8 可执行文件（Windows 用 `.exe`）。在仓库根目录运行 [`node tests/integrations/native.integration.ts "<可执行文件路径>"`](../../tests/integrations/native.integration.ts)。集成测试把样例复制到临时目录，只查询版本、`list` 和 `show`。

若 `global-jr` 和 `decision-records` 都在 `PATH` 中，也可以进入 `examples/decision/` 运行 `global-jr run list.yaml`。[清单](jr.yaml)中的 `"sample decisions"` 是相对工作目录的单个参数，[请求](list.yaml)追加 `list` 和 `--json`。

`global-jr run` 返回数组，首项的 `result` 是 Decision 的完整 JSON。查看其中的 `result.source.kind`（`published-index`）和唯一的合成记录 `261201-color-mode`。索引指纹刻意与正文不同，集成测试用 `show` 核对 `result.warnings`，请保留索引原样。非零退出的处理见[原生命令](../../docs/plugins/binding.md#原生命令)。
