# 把外部程序接到本地动作

已有程序接受命令行参数、向标准输出写 JSON 时，在自己的 `jr.yaml` 里用 `native` 绑定。若要在同一个 Node 应用中反复调用媒体动作，可以改用[串行 Python 会话](#复用-python-进程)。

## 先预览视频检查请求

[视频工具](../../examples/video-size/tools/jr.yaml)把 `ffprobe` 绑定为 `probe`，用固定的 `args` 选择视频流、宽度和 JSON 输出。[编辑项目](../../examples/video-size/editor/jr.yaml)用别名 `video` 引用它，在[请求](../../examples/video-size/editor/check.yaml)里用 `$video.probe: [clip.mp4]` 提供文件名。

按[示例说明](../../examples/README.md#用已有程序检查视频尺寸)准备 `global-jr` 和受信的 `examples/video-size/` 副本，进入 `editor/`：

```sh
global-jr preview check.yaml
```

核对首项的 `action` 为 `video.check`，`input.source` 为 `{ "$video.probe": ["clip.mp4"] }`。预览加载模块，但不启动 `ffprobe`，也不需要视频文件。

实际执行时，`ffprobe` 须在 PATH 中。动作把输入的字符串数组追加到固定参数后，不经过 shell。`clip.mp4` 相对调用目录定位。只向受信调用方开放这些参数。

成功时动作返回解析后的 JSON。非零退出时，即使输出合法 JSON，动作仍然失败。如何取得退出码和诊断见[原生命令](../../docs/plugins/binding.md#原生命令)。

## 在 Node 中绑定程序

用 Node.js 24.18+，把 `@just-run/native-process` 链接到[同版源码](../../docs/development/guide.md#单独消费源码入口)的 `plugins/native-process`，按锁恢复到相邻 `contracts` 的链接。

从 `@just-run/native-process/binding` 导入 `nativePlugin`。调用 `nativePlugin(file, { native, args })` 时，`file` 是清单文件路径。
返回值用作[动作绑定](../execution/README.md)的 `plugin`，绑定时不会启动程序。

### 复用 Python 进程

给 `pythonBinding` 传入支持工作进程协议的动作，例如 [Image Kit 的取色动作 `measure`](../../docs/plugins/native-processes.md#用同一个动作比较)。准备好同版 Image Kit 源码和 Node 依赖后，在 `plugins/native-process/` 试建会话：

```sh
node --input-type=module <<'JS'
import { pythonBinding } from "@just-run/native-process";
import { measure } from "../extensions/image-kit/actions.mjs";

const session = pythonBinding(measure, { version: "0.1.0" }).create();
try {
  console.log(session.pid, session.busy); // undefined false
} finally {
  await session.close();
}
JS
```

实际取色前按 [Image Kit 说明](../extensions/image-kit/README.md)准备 Python 和 Pillow，在 `try` 内用 `await session.action(input)` 传入取色参数。首次发送才启动 Python，后续调用串行复用进程。
