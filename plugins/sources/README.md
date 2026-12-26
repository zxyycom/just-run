# 从使用方的别名找到依赖清单

程序拿到依赖别名后，可以从声明它的清单出发，找到提供方的 `jr.yaml`。只想知道用了哪一版、有哪些入口，在使用方根目录用 [`global-jr deps --in .`](../manager/docs/query.md#选择查询范围) 即可。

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

## 已有锁或包时

**JR 发行依赖**按使用方的 `jr.lock` 核对来源、版本和本机缓存，缺件需另行[恢复依赖](../install/docs/dependencies.md#恢复已有依赖)。`selectDependency` 的第四个参数可[临时指定同源已下载的精确版本](../install/docs/releases.md#临时试用)，不改锁。结果中的 `pin.version` 是选中的版本。

读取作者声明用返回的 `file`，不要把 `pin` 当作清单。`pin.source` 和 `pin.platform` 表示锁定来源和所选制品平台。
作者的同名字段、自定义导出组和依赖绑定附加数据另存于可省略的 `pin.manifestFields`，还原时回到原位置，不得重复指定已校验的入口或依赖地址。

**`package` 绑定**从声明方的直接包依赖找 `jr.yaml`，由 pnpm 选版，不能传第四个参数。

列举依赖时可换用 `/resolve` 的 `findDependencySource`。已声明的可选包缺席时，它返回 `undefined`，点名用 `selectDependency` 则报错。断链时两者都报错。
