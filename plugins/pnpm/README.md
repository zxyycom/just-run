# 为 Node 项目准备包依赖

要在程序里让 pnpm 先准备依赖，再检查实际安装结果，用 [`withPnpm`](#什么时候会写入)。要交付自己的包，见[制包与核对文件](#制包与核对文件)。想把工具接入 `jr.yaml`，用[管理命令或动作](../install/README.md)协调包依赖和 JR 别名。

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

`readPackedManifest` 解析包内的 `package/package.json`，返回 JSON 值。
要核对原文，用同一模块的 `await readPackedManifestBytes(path)` 取得原始字节（`Buffer`）。

两者都用系统 tar 读取这一项，不调用 pnpm，也不解包到磁盘。4 MiB 是 tar 子进程的输出缓冲上限，与 `.tgz` 总大小无关。
直接读取目录中的 `package.json` 不经过这一步。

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
- **还要核对文件**：`packFiles(directory, output)` 生成压缩包，返回 pnpm 报告的包名 `name`、版本 `version` 和包内相对路径集合 `files`（`Set<string>`）。由调用方与[预期交付内容](../build/docs/package.md#检查包内文件与依赖)对照。

需要在制包前调整交付内容时，先调用 `planPack({ directory, manifest, metadataArchive })`。
若作者设置了 `publishConfig.directory`，以它指定的目录为包根。`manifest` 传该目录的 `package.json` 对象。按返回值准备新目录：

- `sources` 是包内相对路径到源文件绝对路径的 `Map`，按它复制除包根 `package.json` 外的文件。
- `package.json` 用发布清单副本 `packed` 写入，保留 pnpm 解析的工作区依赖和发布配置。

只有在 pnpm 工作区内或声明了 `publishConfig` 时，`planPack` 才会写临时包 `metadataArchive` 并[用系统 tar 读取发布清单](#安装前核对本地包)。调用方负责在成功或失败后清理临时包。
