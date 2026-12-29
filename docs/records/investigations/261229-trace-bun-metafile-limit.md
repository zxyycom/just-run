# Bun 报告为何触发请求上限，哪些 JR 文档会在交付时超限？

根清单专项报“请求文本超过 1 MiB”时，Bun 已生成制品。JR 用 `readDocument` 读取依赖报告 `just-run.min.mjs.json`，误用了请求上限。
改按 JSON 读取并核对输入和导出后，原失败布局通过。反过来，只检查作者原文会漏掉改写后才超限的清单和请求。

历史验收环境：2026-12-29，Linux x86_64，Node.js 26.8.2、Bun 1.4.4、pnpm 11.9.0。
以下数据只适用于当时的样本。取舍见[按用途选择解析约束](../decisions/261229-apply-document-limits-by-purpose.md)，现行规则见 [JR 文档的解析与展开](../../../plugins/dsl/docs/requests.md#文件格式)。

## 目录深度怎样影响报告？

在 `c3f6a1c` 运行 [`node tests/distribution/root-manifest.integration.ts`](../../../tests/distribution/root-manifest.integration.ts)，把临时目录设在系统默认目录下两级时失败。
改用默认目录，或在依赖和临时目录共享较近祖先的干净副本中运行，完整专项均通过。

为分辨目录布局和 Settings 改动的影响，用 `git archive` 将两版依次展开到同一路径，沿用专项的入口重排和链接规则。
固定 740 个第三方输入的路径与内容，分别调用各版的 `writeComposition` 和 `compile(..., "builder")`：

| 源码修订 | 报告输入数 | 报告字节数 | 超出 1 MiB 的字节数 |
| --- | ---: | ---: | ---: |
| `5faa2ea` | 974 | 1,053,708 | 5,132 |
| `c3f6a1c` | 975 | 1,054,805 | 6,229 |

- **实测**：两版均在 Bun 成功后报超限。报告相差 1,097 字节，`5faa2ea` 已能复现，故与 [#24 和 Settings 复验](261229-verify-hosted-settings.md)分开验收。
- **推算**：样本中第三方路径出现 3,683 次。若每处都多一级 `../`，报告会增加 11,049 字节。实际增量取决于哪些相对路径改变。
- **单项对照**：同深度临时副本仍失败。只把 `compile` 的报告读法换成 `parseJson(await readFile(..., "utf8"))`，完整专项通过。
  原仓库的 [`node --test tests/execution/document.test.ts`](../../../tests/execution/document.test.ts) 也通过。

## 构建记录和发行清单分别检查什么？

以下以 `fcb079e` 为基线，与上面两版同为 JR `0.3.0`。修复验收用 `4728b8c`，除根清单专项外使用临时项目和合成依赖。
当时的验收范围可用 `git show a006b4b:changes/align-document-boundaries/tasks.md` 核对。

- **Bun 报告**：原失败布局完成自举，移走源码后随版工具可用。另用[长导出名](../../../tests/distribution/compile.test.ts)放大报告，[编译器](../../../plugins/build/compile.ts)能核对输入和导出，同一文件按请求读取仍超限。
- **JR 构建记录**：18 个入口各引入同一组 96 个模块，`build.json` 达 1,225,076 字节。基线构建成功，写入本地发行源前失败。
  修复后，发行索引为 3,350 字节，版本清单为 3,207 字节。按锁冻结恢复，移走源码和发行源，首尾动作返回 4560 和 4577。

向大构建记录分别注入解码后重名的键、错误摘要、非有限数或过深的交付声明，发布均失败，未写入新版本。模块依赖图只留在 `build.json`，而[交付声明](../../../plugins/build/docs/artifacts.md#哪些清单数据会交付)还要写入 JR 清单。

## 同一份 `package.json` 何时会超限？

### 只作包元数据

只增加无关元数据，Node 能读，基线 JR 却在依赖定位、托管或安装时拒绝。修复后可[冻结托管依赖](../../../tests/hosting/host-dependencies.test.ts)和[核对受管安装](../../../tests/distribution/delivery-targets.test.ts)。

分别放入长字符串（文件共 1,050,106 字节）、100,010 个数或 120 层数组。只换读取入口，后两项仍在 [`planPack`](../../../plugins/pnpm/pnpm.ts) 复制清单时失败。
按包元数据复制后，普通项目和工作区均能预演、制包，解包读出的值与原值相同。

把三类数据放进同一个插件包，移走作者目录。使用方从本地包安装，再移走 `node_modules` 按锁离线恢复。两次调用动作都得到 42，包元数据逐值相同，恢复前后 `pnpm-lock.yaml` 字节不变。

### 同时用作 JR 数据文件

清单用 `./package.json#/version` 取值，包元数据中另有 70,000 个 `"abcdefgh"`。
版本号不变，源码文件为 770,050 字节，pnpm 归档里的 `package/package.json` 解压后为 1,120,066 字节。

用两种排版可独立复核字节差异。两份 JSON 解析值相同，只有前者能作 JR 数据文件：

```js
const pkg = { name: "example", version: "1.0.0", metadata: Array(70000).fill("abcdefgh") };
console.log(Buffer.byteLength(JSON.stringify(pkg) + "\n"));          // 770050
console.log(Buffer.byteLength(JSON.stringify(pkg, null, 2) + "\n")); // 1120066
```

| 场景 | 中间版 `5094152` | 修复后的对照 |
| --- | --- | --- |
| [制包](../../../tests/distribution/plugin-package.integration.ts) | 紧凑的暂存文件能读，制包成功，包内清单却读不回 | 直接或间接引用超限时未留下目标 `.tgz`，即使只有未用定义仍读取它。普通项目无引用时，4,194,357 字节的包清单能归档 |
| [移除依赖](../../../tests/installation/pnpm.integration.ts) | 只改包依赖时沿用旧的清单展开结果 | 版本引用超限时保留原文和锁；同样的引用文本放在顶层 `extra`，按普通数据处理，移除成功 |

## 哪些 JR 清单会在交付时越界？

- **[发布](../../../tests/distribution/author.test.ts)**：同一依赖在版本目录中的地址比索引里多一级 `../`。一组只有版本清单超过 1 MiB，发布失败，原索引和旧版保留。
  另一组两份 YAML 都能解析，但只有索引能展开。新版本同样被拒绝；未超限的对照仍能发布和选版。
- **[安装缓存](../../../tests/installation/install.test.ts)**：两个动作引用同一份声明。展开后，540,271 字节的发行清单变成 1,080,147 字节的缓存清单。基线能写出却读不回；修复后更新失败，保留原版本和使用方锁。
- **[发行快照](../../../tests/distribution/delivery-releases.test.ts)**：大于 1 MiB 的 `jr.lock` 能恢复恰好 1 MiB 的缓存清单。快照另补资源列表后清单超限，打包在生成归档前失败。

## 请求不足 1 MiB，为什么仍不能上传附件？

用 [`prepareInputs`](../../../plugins/inputs/README.md#只交接声明过的附件) 和模拟上传回调对照 `fcb079e` 与 `60c2f2d`。`show` 只声明槽位 `/src`，文件 `a` 只含一个字节 `x`。
核准读取后，传入文件所在目录。回调次数衡量是否开始补件，不代表服务受理。

**结构超限**：按[深度和节点用例](../../../tests/execution/inputs-invocation.test.ts)构造两组请求，将 `variants` 改写为 `tasks`，把 `$file` 替换为 `{sha256, size}`。
改写后分别为 336 和 211,901 字节，前者深度达到 101，后者有 100,002 个值。基线两组都调用了上传回调，修复后均为零次。

**展开超限**：下例只改变数组长度 `n`。两份原请求都能展开，替换后的 JSON 都能解析，但每个数组项的来源路径和结果路径都含长键：

```js
const request = { run: { $show: { src: { $file: "a" }, ["x".repeat(880)]: Array(n).fill(0) } } };
```

| 数组长度 | 替换后的 JSON 字节数 | 重新展开 | 基线回调次数 | 修复后回调次数 |
| ---: | ---: | --- | ---: | ---: |
| 9,414 | 19,825 | 通过 | 1 | 1 |
| 9,415 | 19,827 | 请求展开超限 | 1 | 0 |

另据 `a006b4b` 留存的回环验证，真实客户端对较小样本能上传，替身能展开请求；较大样本只查询槽位。基线先上传再被拒绝。这个分界只适用于上述输入。

## 大型元数据会改变平台要求吗？

仅加注释，把 pnpm 生产锁从 1 MiB 增至 1,048,577 字节，基线就把原本通用的包限定到制作机的系统和架构。修复后保持格式 2、`any`；加上 CPU 限制后保留平台约束。

用 `fcb079e` 编译的独立安装器读取含大型生产锁或 Node 包清单的新通用包，会误报“通用归档包含受限文件”。
修复后，打包时检查[随包安装器](../../../plugins/delivery/docs/directory.md#制作应用包)的读取能力，归档格式未变。新安装器能读取这次复验的既有格式 1、2 样包。

平台分类、安装和升级只在 Linux x86_64 验证。`any` 是样包的分类结果，其他目标环境仍需用同一制品试装和运行。
