# 根清单专项为何在 Bun 构建后报“请求文本超过 1 MiB”？

2026-12-29 · Linux x86_64 · Node.js 26.8.2 · Bun 1.4.4。

超限的是 Bun 生成的 `just-run.min.mjs.json`，不是入口代码。[编译器](../../../plugins/build/compile.ts)用 `readDocument` 读取这份构建报告，触发了[请求文档的 1 MiB 上限](../../../plugins/dsl/document.ts)。
基线 `5faa2ea` 已能复现，与已通过的 [#24 和 Settings 复验](261229-verify-hosted-settings.md)分开验收。

## 哪些条件会影响结果？

在 `c3f6a1c` 工作区运行 [`node tests/distribution/root-manifest.integration.ts`](../../../tests/distribution/root-manifest.integration.ts)，临时目录设在系统默认目录下两级时失败。
改用系统默认目录，或在依赖与临时目录共享较近祖先的干净副本中运行，完整专项均通过。

单入口对照沿用专项的重排和链接规则，用 `git archive` 将两版依次展开到同一路径。固定 740 个第三方输入的路径和内容，分别调用各版的 `writeComposition` 和 `compile(..., "builder")`。

| 修订 | 报告输入数 | 报告字节数 | 超出 1 MiB 的字节数 |
| --- | ---: | ---: | ---: |
| `5faa2ea` | 974 | 1,053,708 | 5,132 |
| `c3f6a1c` | 975 | 1,054,805 | 6,229 |

两版均先完成 Bun 构建，再由 JR 报超限。Settings 增量为 1,097 字节。影响大小的是报告中反复出现的相对依赖路径，而非特定目录名。
本次第三方路径出现 3,683 次，若每处多一级 `../`，推算会增加 11,049 字节。

## 后续如何验收？

- **同深度临时副本**：原读法仍失败。仅在 `compile` 中改用 `@just-run/dsl/document` 的 `parseJson(await readFile(..., "utf8"))` 读取报告，完整专项通过。
- **原仓库**：[`node --test tests/execution/document.test.ts`](../../../tests/execution/document.test.ts) 通过。

试验支持将工具报告与请求限额分开处理，尚未改动通用构建器。后续应在原失败布局复跑完整专项，并确认仍拒绝 JSON 重复键、校验 Bun 报告结构，用户请求仍限 1 MiB。
