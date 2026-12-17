---
name: just-run
description: 在有 Just Run（jr）的环境中查找和调用现有命令或动作。需要处理文件、批量运行、组合工具，或准备为项目编写临时插件时，先核对可用入口。
---

# 用 Just Run 找到并使用工具

`jr` 从工作目录向上找最近的 `jr.yaml`，没有项目时使用全局环境。`global-jr` 直接调用全局命令。管理命令沿用入口选定的环境；要用全局命令管理本地依赖，显式传 `--project <项目根目录>`。

没有命令链接时，直接用 `node just-run.min.mjs` 或 `node <仓库根>/src/cli.ts`。两者都按 JR 清单默认启动 `jr`。要调用 `global-jr`，仅为该次调用设 `JR_INVOKED_AS=global-jr`。只能选这两个公开名，改文件名不会切换入口。安装后可分别链接两个命令。

1. **查入口**：有本地项目时，用 `global-jr project inspect` 读最近清单。在项目根用 `global-jr plugin list --project .` 和 `global-jr plugin info <名称> --project .` 查公开入口与契约。`--project .` 只查当前目录。查全局时用 `global-jr --help` 看管理命令，用 `global-jr plugin list` 查已启用的工具。同名结果按 `kind` 和 `project` 区分。
2. **选调用方式**：清单顶层有 `defaultCli: tools` 时，用 `jr --help` 查看 `exports.cli.tools`，用 `jr <子命令>` 调用。省略 `defaultCli` 时，按导出名用 `jr <命令> --help` 查看命令树，名为 `jr` 的导出也要写 `jr jr --help`，独立脚本按作者说明操作。全局命令用 `global-jr <命令>`。需要组合或批量运行时，按动作契约写请求。`global-jr preview <请求文件>` 和 `global-jr run <请求文件>` 默认从工作目录向上找项目；没有项目时，在请求文件前加 `--config <本地配置>`。预览会加载模块，先确认项目或配置受信，核对展开后的动作、输入和来源，再按授权执行。
3. **补依赖**：已有声明时，先核对 `jr.yaml` 和 `jr.lock`，获准后用 `global-jr install --project .` 恢复。另查已授权的源时，单独用 `global-jr plugin list --source <源名>`。带目标的 `install` 只取件；获准新增项目依赖后用 `global-jr use <目标> --project .`，会改写声明和锁。全局启用的工具不会自动成为本地动作。
4. **补实现**：现有入口无法完成任务时，在隔离目录中写最小函数，在 `jr.yaml` 的 `exports.actions` 声明它，用合成请求检查结果。

安装、修改环境、对外发送数据和产生费用均按当次授权执行。报告实际使用的入口、结果及未验证的部分。
