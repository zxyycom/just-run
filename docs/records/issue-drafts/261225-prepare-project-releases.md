# 项目怎样定版、准备制品并交给发布工作流？

状态：已收束 · 更新：2026-12-25

## 起因

JR 的 [Settings 包](../decisions/261224-deliver-settings-as-node-package.md)随 JR 定版。仓库里的可选插件也声明了对 Settings 的精确依赖。升级 JR 时，哪些声明跟着更新？哪些插件需要另发新版？

## 思路怎么变了

最初考虑用仓库脚本串联 JR 的发行步骤。其他项目也要核对版本、挑选制品，于是把这些操作归入[通用构建能力](../decisions/261225-reuse-versioning-and-release-actions.md)，沿用 JR 请求组合。现有 [`publish`](../../../plugins/build/docs/artifacts.md#构建与发布) 已能写入本地发行源。JR 选择由[云端工作流](../decisions/261225-publish-jr-from-a-cloud-workflow.md)发布正式版，把远端写入权限留给发布作业。

选发行附件时又遇到平台问题。原先[归档](../../../plugins/delivery/archive.ts)和[安装清单](../../../plugins/delivery/managed.ts)都检查制作机的系统和架构。纯 JR 包在 Linux 上安装成功，只能证明这一环境可用。是否需要分包，按[实际运行要求](../decisions/261225-derive-installation-targets-from-artifacts.md)判断。

## 结论与去向

- **版本**：按[显式联动](../decisions/261225-resolve-linked-versions-for-release.md)选择字段。Settings 与 JR 同版；插件可以只更新 Settings 依赖。若依赖变化使交付内容改变，插件下次发行须另定新版本。
- **制品**：项目作者按[交付目标](../../../plugins/build/docs/artifacts.md)组合动作。例如只分发一条命令时，可单独生成和复核附件摘要。纯 JR 离线包用同一份文件在目标平台试装，应用另按[实际交付内容](../../../plugins/delivery/docs/directory.md#目标平台与可移植性)判断是否可复用。
- **发行**：JR 维护者按[云端发行流程](../../development/releasing.md)交付验收原件；使用方按[安装方式](../../releases/0.3.0.md#从-020-升级)选择升级路径。

对应 Change：`link-project-versions`、`derive-delivery-requirements`、`prepare-release-assets`、`prepare-cloud-release`。
