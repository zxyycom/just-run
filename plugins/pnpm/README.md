# 为 Node 项目准备包依赖

要离线查明项目要求哪一版包，先[读取直接依赖](#读取直接依赖)。要让 pnpm 准备依赖并检查实际安装结果，用 [`withPnpm`](#什么时候会写入)。要交付自己的包，见[制包与核对文件](#制包与核对文件)。想把工具接入 `jr.yaml`，用[管理命令或动作](../install/README.md)协调包依赖和 JR 别名。

## 读取直接依赖

按[源码入口准备](../../docs/development/setup.md#单独消费源码入口)链接本包及其依赖。用 Node.js 24.18+ 在消费方运行，传入要查的项目目录和包名：

```js
import { createRequirements } from "@just-run/pnpm/requirements";

const read = createRequirements();
const result = await read(process.cwd(), "just-run");
console.log(result.kind, result.manifest);
if (result.kind === "locked") console.log(result.lock, result.version, result.integrity);
```

`read(directory, name)` 只查该目录的 `package.json`，不向上借用声明。子入口同时导出 TypeScript 类型 `Requirement`。返回的 `manifest` 和 `lock` 都是绝对路径。

| 结果 | 如何使用 |
| --- | --- |
| `absent` | 缺少清单，或 `dependencies` 和 `devDependencies` 都没直接声明该包。到此不查锁。 |
| `unlocked` | 有直接声明，确认适用的锁不存在。用 `group` 和 `specifier` 查看依赖组和非空 SemVer 版本或范围。 |
| `locked` | 除声明外，还返回锁位置、精确 `version`、原包的 SHA-512 `integrity` 和锁能证明的 `source`。没有来源字段时，调用方须另行限定受信来源。 |
| 抛错 | 按错误位置核对文件权限、重复声明、工作区归属和锁内容。缺成员、规格不同或不支持的解析不能当作无锁；用 pnpm 同步后重新读取。 |

支持 pnpm 11.9.0 的 `lockfileVersion: '9.0'`，独立项目或默认共享锁。
工作区按 `pnpm-workspace.yaml` 的 `packages` 核对成员，排除规则优先，顺序不限。根键是 `.`，成员键是用 `/` 分隔的相对路径。

只核对目标依赖的组、规格、成员解析和对应的 `packages`、`snapshots` 条目：

- 普通版本须满足声明。锁明确提供无凭据、无查询参数的 HTTPS 原包地址时，`source` 取该地址。
- 本地 `file:` 仅支持已锁定的 `.tgz` 和 `.tar.gz`。声明相对成员目录，锁中解析和原包地址相对锁目录，三者须指向同一位置。`source` 是 `file:` 加绝对路径，不要求原包仍在。
- 不解析目录链接、别名、带同伴依赖后缀的版本或分支锁。不运行 pnpm、项目代码或钩子，不检查安装目录，也不授予制品信任。

一次批量预览共用一个 `read`，每个锁路径只读取和解析一次，包括并发查询。读取器不加锁，不能防止外部改写。下次启动、确认或重验时重新调用 `createRequirements()`。

## 安装前核对本地包

保留相邻的 `contracts` 和 `paths`，按本包的锁恢复链接、`semver` 和 `yaml`。其他项目将 `@just-run/pnpm` 链接到这个[同版源码目录](../../docs/development/setup.md#单独消费源码入口)。
准备好系统 tar，在 `plugins/pnpm/` 用 Node.js 24.18+ 运行，把路径换成已有的受信 `.tgz`：

```sh
node --input-type=module - /path/to/stamp.tgz <<'JS'
import { pnpmVersion, readPackedManifest } from "@just-run/pnpm";

const pkg = await readPackedManifest(process.argv[2]);
console.log(pkg.name, pkg.version, pnpmVersion);
JS
```

例如 `stamp 1.2.0 11.9.0`。前两项可与预期包名和版本对照。末项是 JR 要求的 pnpm 版本。

两个只读入口都从 `@just-run/pnpm` 导入，按要核对的内容选择：

- **字段值**：`await readPackedManifest(path)` 用 `JSON.parse` 解析包内的 `package/package.json`，由调用方核对返回值的字段。
- **归档原文**：`const bytes = await readPackedManifestBytes(path)` 取得解压后的 `Buffer`。用 `bytes.length` 核对实际字节数，重新序列化 JSON 可能改变排版。

两者都用系统 tar 读到内存，无需运行 pnpm。tar 的输出缓冲上限为 4 MiB，限制的是读出的清单，不是 `.tgz` 总大小。

## 什么时候会写入

实际操作前，在 PATH 中提供 pnpm 11.9.0。确认包来源和联网权限，并取得目标目录及[工作区共享锁和模块目录](../install/docs/dependencies.md#pnpm-与工作区)的写入授权。JR 调用 pnpm 时禁用安装脚本和自定义 pnpmfile 钩子。

从包根导入 `withPnpm`，按 `withPnpm(input, apply, resources?)` 传参：

- `input` 用 `directory` 选使用方目录，`operation` 选 `install`、`add`、`update` 或 `remove`。添加和移除要给 `target`。
  只有无目标的 `install` 可设 `frozenLockfile: true`，仍可能写入模块。
- pnpm 成功后才调用异步函数 `apply()`，其返回值就是调用结果。若检查失败，在回调中抛错，`withPnpm` 会[尝试恢复声明、锁和模块](../install/docs/dependencies.md#移除依赖与处理失败)。回调自行写出的其他文件由调用方负责。
- 非冻结的 `install` 和 `add` 可用 `resources` 指向完整 JR 资源目录。`packages/bundled.json` 列的是包目录名；各目录的 `package.json` 须提供符合 [JR 规则](../paths/README.md#检查包名)的唯一包名和精确版本。
  随版包只匹配精确版本，优先保留已锁定的包和用户指定的来源。

`withPnpm` 按工作区根的 `package.json` [路径加锁](../paths/README.md#按路径加锁)，直到 `apply` 或失败回滚结束。不同成员共用这把锁。遇到“无法独占 pnpm 工作区”时，先检查同一工作区的并行操作，等它结束后重试。

## 制包与核对文件

在 PATH 中提供 pnpm 11.9.0。以下异步函数从 `@just-run/pnpm` 导入。`directory` 指向包根，`output` 和 `metadataArchive` 都用获准写入的新文件绝对路径。

- **只生成压缩包**：`runPnpm(directory, ["pack", "--out", output])`。
- **还要核对文件**：`packFiles(directory, output)` 生成压缩包，返回 pnpm 报告的包名 `name`、版本 `version` 和包内相对路径集合 `files`（`Set<string>`）。
  由调用方与[预期交付内容](../build/docs/package.md#检查包内文件与依赖)对照。要核对最终包的清单内容，再[读取归档](#安装前核对本地包)。

制包前要调整交付内容，先调用 `planPack({ directory, manifest, metadataArchive })`。
若作者设置了 `publishConfig.directory`，以它指定的目录为包根。

`manifest` 传包根的 `package.json` 对象。`planPack` 在预演前复制它，遇到非有限数、稀疏数组或循环引用会报错。按返回值准备新目录：

- `sources` 是包内相对路径到源文件绝对路径的 `Map`，按它复制除包根 `package.json` 外的文件。
- `packed` 用来写入 `package.json`。调整这个副本不会改动传入的对象。

项目在 pnpm 工作区内或声明了 `publishConfig` 时，`planPack` 另写临时包 `metadataArchive`，用系统 tar 读取 pnpm 生成的发布清单作为 `packed`。
调用方负责在成功或失败后清理临时包。其余项目的 `packed` 直接取传入清单的副本。
