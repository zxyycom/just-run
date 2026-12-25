# 项目怎样定版、准备制品并交给发布工作流？

状态：已收束 · 更新：2026-12-25

## 起因

JR 的 [Settings 包](../decisions/261224-deliver-settings-as-node-package.md)随 JR 定版。仓库里的可选插件也声明了对 Settings 的精确依赖。升级 JR 时，哪些声明跟着更新？哪些插件需要另发新版？

## 思路怎么变了

最初考虑用仓库脚本串联 JR 的发行步骤。其他项目也要核对版本、挑选制品，于是把这些操作归入[通用构建能力](../decisions/261225-reuse-versioning-and-release-actions.md)，沿用 JR 请求组合。现有 [`publish`](../../distribution/build.md#构建与发布) 已能写入本地发行源。JR 正式版将交给[云端工作流](../decisions/261225-publish-jr-from-a-cloud-workflow.md)发布，本机准备制品无需配置上传渠道。

选发行附件时又遇到平台问题。原先[归档](../../../plugins/delivery/archive.ts)和[安装清单](../../../plugins/delivery/managed.ts)都检查制作机的系统和架构。纯 JR 包在 Linux 上安装成功，只能证明这一环境可用。是否需要分包，按[实际运行要求](../decisions/261225-derive-installation-targets-from-artifacts.md)判断。

## 结论与去向

按[显式联动版本](../decisions/261225-resolve-linked-versions-for-release.md)分开定版和试构建。例如 Settings 与 JR 同版；独立插件可以只更新对 Settings 的依赖，自身另行定版。仅分发一条命令的项目也能单独核对附件，无需安装 JR 的发布工作流。

实施分为 `link-project-versions`、`derive-delivery-requirements`、`prepare-release-assets` 和 `prepare-cloud-release`。项目作者见[构建与发布](../../distribution/build.md)，维护者见[云端发行](../../development/releasing.md)。旧版用户按[安装方式](../../releases/0.3.0.md#从-020-升级)选择过渡路径，只有已有受管清单的安装根适用原地升级。
