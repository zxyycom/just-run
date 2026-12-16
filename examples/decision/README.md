# 只读查询 Decision 0.2.8

从 Just Run 仓库根运行 `node workflows/native.ts <decision-records 可执行文件>`。程序路径只写入临时清单。若 PATH 中已有该程序，也可在本例目录运行 `jr run list.yaml`。

`sample decisions` 是一条合成的已发布记录。索引中的指纹刻意与当前正文不同，使 `show 261201-color-mode --json` 产生版本警告。不要同步索引。工作流只调用版本查询、`list` 和 `show`。

`args` 中的固定参数与请求中的字符串数组按顺序传入，不经过 shell。成功时动作返回完整 JSON，警告仍走标准错误；非零退出由 `NativeExit.exitCode` 和 `NativeExit.output` 分别保留退出码及可解析的 JSON 诊断。
