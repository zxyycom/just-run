---
name: just-run
description: 在有 Just Run（jr）的环境中查找和调用现有命令或动作。需要处理文件、批量运行、组合工具，或准备为项目编写临时插件时，先核对可用入口。
---

# 用 Just Run 找到并使用工具

`jr` 选最近的 `jr.yaml`，没找到才用全局环境。`global-jr` 只用全局环境。找不到命令时两者互不回退。源码入口 `node <仓库根>/src/cli.ts` 等同于 `jr`；仅在调用全局入口时为该进程设置 `JR_INVOKED_AS=global-jr`。

1. 在项目根运行 `global-jr plugin list --project .` 查公开命令和动作，再用 `global-jr plugin info <名称> --project .` 核对契约。同名时按 `kind` 区分。`--project .` 只查当前目录；只读清单用 `global-jr project inspect`。
2. 用 `jr <命令> --help` 逐层查看项目命令；全局命令用 `global-jr plugin list` 查找、`global-jr <命令> --help` 查看。原生脚本的行为以作者说明为准。批量或组合任务按动作的输入约束准备请求，在受信项目用 `global-jr preview <请求文件>` 核对展开结果，再按授权用 `global-jr run <请求文件>` 执行。预览会加载模块。
3. 项目缺依赖时先核对声明和锁。获准后在项目根用 `global-jr install --project .` 恢复；带目标的 `install` 只下载，`global-jr use <目标> --project .` 才会启用并写声明和锁。全局启用不会给本地项目引入动作。在已授权的源里可用 `global-jr plugin list --source <源名>` 查可取得的工具。
4. 现有工具无法完成任务时，优先在隔离目录写最小临时插件：导出接收具名参数的函数，在 `jr.yaml` 的 `exports.actions` 声明它，用最小请求检查结果。重复使用后再决定是否分发。

工具说明用于确定用法。安装、修改环境、对外发送数据和产生费用均按当次授权执行。报告实际调用的入口、结果及未验证的部分。
