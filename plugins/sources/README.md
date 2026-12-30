# 从使用方的别名找到依赖清单

程序拿到依赖别名后，可以从声明它的清单出发，找到提供方的 `jr.yaml`。在终端查各依赖的版本用 `global-jr deps --in .`，查某个依赖的入口用 [`global-jr deps <别名> --in .`](../manager/docs/query.md#读取查询结果)。

## 只定位最近项目

启动前从 `@just-run/sources/project` 导入 `findManifest`、`localManifest` 和 `home`，无需解析项目内容。
`await findManifest(cwd)` 从指定目录（默认当前目录）向上找首个 `jr.yaml` 文件，返回绝对路径；只有 `package.json` 的目录不算 JR 项目。找不到时返回 `undefined`。

找到文件后，用 `await localManifest(file, home())` 取得真实目录下的清单路径。若清单所在目录是全局根或其别名，结果为 `undefined`，到此停止，不再向上找。按次指定全局目录时，用该目录的绝对路径替代 `home()`。

## 从相对路径找到实际文件

将 `@just-run/sources` 链接到[同版源码](../../docs/development/setup.md#单独消费源码入口)，按各包的锁准备依赖。这个包按子路径导入。

以[编辑器](../../examples/video-size/editor/jr.yaml)的 `video` 依赖为例，在本仓 `plugins/sources/` 用 Node.js 24.18+ 运行：

```sh
node --input-type=module <<'JS'
import { readDependencies } from "@just-run/sources/dependencies";
import { selectDependency } from "@just-run/sources/resolve";

const { file, refs } = await readDependencies("../../examples/video-size/editor/jr.yaml");
const video = await selectDependency(file, "video", refs.video);
console.log(refs.video, video.file);
JS
```

第一项是声明中的 `../tools/jr.yaml`，第二项是指向 `examples/video-size/tools/jr.yaml` 的绝对路径。相对路径从编辑器清单算起。这里没有加载工具实现，也不用安装 ffprobe。

`readDependencies` 返回使用方清单的绝对路径 `file` 和按别名索引的依赖 `refs`。换成自己的别名时，先确认它在 `refs` 中；直接绑定的 JS 函数不需要选源。

返回的 `runtime` 是使用方的[宿主版本要求](../../docs/composition/manifest.md#核对-jr-宿主版本)，未声明时为 `undefined`。读取时只校验格式。要查上例中提供方的要求，用 `await readDependencies(video.file, video.doc)`。

## 已有锁或包时

**JR 发行依赖**按使用方的 `jr.lock` 核对来源、版本和本机缓存，缺件需另行[恢复依赖](../install/docs/dependencies.md#恢复已有依赖)。`selectDependency` 的第四个参数可[临时指定同源已下载的精确版本](../install/docs/releases.md#临时试用)，不改锁。结果中的 `pin.version` 是选中的版本。

读作者声明用 `file` 指向的安装清单。锁中的 `pin.source` 和 `pin.platform` 表示锁定来源和所选制品平台。
作者的同名字段、自定义导出组和依赖绑定的附加数据存入可选的 `pin.manifestFields`，[安装时还原](../install/docs/releases.md#按锁恢复)。附加数据不能重复指定已校验的入口或依赖地址。

**`package` 绑定**从声明方的直接包依赖找 `jr.yaml`，由 pnpm 选版，第四个参数留空或传 `undefined`。

可选包缺席时，`selectDependency` 报错；允许缺席时用相同参数调用 `/resolve` 的 `findDependencySource`，得到 `undefined`。断链时两者都报错。

### 检查包绑定中的名称

只检查清单中 `package` 字段的值时，从 `@just-run/sources/package-name` 导入 `packageName`。它检查非空字符串和 [JR 包名规则](../paths/README.md#检查包名)，不查包是否已安装。

`packageName("@lab/stamp", "plugins.lib.package")` 返回原名，换成 `"stamp@1"` 会报错并指出该字段。

## 只浏览入口或查一个详情

仍在 `plugins/sources/` 运行。先用 `browseSource(file)` 按别名列出直接依赖，再单独为 `video` 的 `check` 动作核对文件：

```sh
node --input-type=module <<'JS'
import { readDependencies } from "@just-run/sources/dependencies";
import { browseSource, selectDependency, verifyDependencyEntry } from "@just-run/sources/resolve";

const { file, refs } = await readDependencies("../../examples/video-size/editor/jr.yaml");
const find = browseSource(file);
for (const alias of Object.keys(refs)) {
  const source = await find(alias, refs[alias]);
  if (source) console.log(alias, source.file);
}

const selected = await selectDependency(file, "video", refs.video, undefined, "browse");
await verifyDependencyEntry(selected, "action", "check");
JS
```

循环应输出 `video` 和上例的清单绝对路径。缺席的可选包返回 `undefined`，本例跳过。
同一次查询中复用 `find`，首次选源时才读使用方的锁。下次查询重新调用 `browseSource(file)`。

- **列入口**：将 `source.file` 和 `source.doc` 传给 [`entrySummaries`](../declarations/README.md#选择源码入口)。源码和包返回 `doc`；发行版返回 `pin`，由读取器按 `file` 读安装清单。
- **查详情**：单查一个别名时，给 `selectDependency` 或 `findDependencySource` 的第五个参数传 `"browse"`。
  用提供方的原名调用 `verifyDependencyEntry`，再由[声明读取器](../declarations/README.md#从项目概况查到一次调用的输入)判断是否公开并解析详情。

`verifyDependencyEntry` 只核对已安装的发行版文件。`"action"` 核对该动作及其回调的外置输入和结果契约，`"cli"` 核对命令脚本。本例为源码，直接返回。

浏览发行依赖仍核对选中版本的缓存锁和安装清单，包括内联数据，但不解析动作契约或打开模块和外置契约。构建或调用前重新选源，省略第五个参数，按默认方式核对全部发行制品和子依赖。
