# 从公开描述到实际调用

验证环境：Windows、Node.js 24.20.0、pnpm 11.9.0、Bun 1.4.0。以下命令从 JR 根目录运行；使用临时消费项目和离线制品。

## 描述与校验

- `node workflows/capabilities.ts` 只读检查 19 个项目、122 个公开入口。外部 mdpeek 命令由专用工作流提供，未将缺少的外部可执行文件当作已验收制品。
- `node workflows/capabilities.ts count transform package` 验证入口、序号、目标文件、业务参数及预期值。未知动作、缺失模块、空文本和错误结果均能定位；同一份文本仅换回调，从 `QUICK START` 变为 `(Quick start)`。
- `command-tree`、`discovery`、`declarations`、`schema-inputs`、`mounts` 和 `plugin-package` 工作流对照旧子命令文本数组、动作数组输入、多例、同名异类、回调约束、来源与挂载路径。独立制品与可组合包承担不同的帮助和运行责任。

## 交付

独立试用者只读取安装版命令帮助和随版 Markdown，复制笔记示例，在新目录自行编写消费清单及请求。CLI 和 YAML 计数均为 11；从入口查询看出 `/via` 的约束，只替换回调得到 `QUICK START` 和 `(Quick start)`。另经实际 PowerShell 与 `.cmd` 复验命令改名和两个结果。

回调对象是使用方输入，不能无条件改写其中的动作名。从提供方复制示例时，直接保留 `$upper` 会报未绑定；在使用方写 `$book.upper`。随版[项目说明](../../../docs/projects.md#从查询结果替换回调)给出这一步。

[示例契约](../../../docs/records/decisions/261218-share-examples-through-public-descriptions.md)保留参数原义。默认帮助显示对象，显式渲染按当前命令名生成；验收预期不混在动作输入中。
