# 把外部程序接到本地动作

已有程序接受字符串参数、向标准输出写 JSON 时，在 `jr.yaml` 里用 `native` 绑定，或[在 Node 中绑定程序](#在-node-中绑定程序)。每次调用启动独立进程。要在同一个 Node 应用中连续调用支持复用的媒体动作，可用[串行 Python 会话](#复用-python-进程)。

## 先预览视频检查请求

[视频工具](../../examples/video-size/tools/jr.yaml)把 `ffprobe` 绑定为 `probe`，用固定的 `args` 选择视频流、宽度和 JSON 输出。[编辑项目](../../examples/video-size/editor/jr.yaml)用别名 `video` 引用它，在[请求](../../examples/video-size/editor/check.yaml)里用 `$video.probe: [clip.mp4]` 提供文件名。

按[示例说明](../../examples/README.md#用已有程序检查视频尺寸)准备 `global-jr` 和受信的 `examples/video-size/` 副本，进入 `editor/`：

```sh
global-jr preview check.yaml
```

核对首项的 `action` 为 `video.check`，`input.source` 为 `{ "$video.probe": ["clip.mp4"] }`。预览加载模块，但不启动 `ffprobe`，也不需要视频文件。

实际执行时，`ffprobe` 须在 PATH 中。`clip.mp4` 作为最后一个参数原样传入，不经过 shell，相对调用目录定位。只向受信调用方开放这些参数。

成功时动作返回解析后的 JSON。非零退出时，即使输出合法 JSON，动作仍然失败。参数拼接、路径和退出诊断见[原生命令](../actions/docs/binding.md#原生命令)。

## 在 Node 中绑定程序

用 Node.js 24.18+，把 `@just-run/native-process` 链接到[同版源码](../../docs/development/setup.md#单独消费源码入口)的 `plugins/native-process`，按锁恢复到相邻 `contracts` 的链接。

从 `@just-run/native-process/binding` 导入 `nativePlugin`。调用 `nativePlugin(file, { native, args })` 时，`file` 是清单文件路径。
返回值用作[动作绑定](../execution/README.md)的 `plugin`，绑定时不会启动程序。

## 复用 Python 进程

`pythonBinding` 接收支持[工作进程协议](docs/python.md#传输与失败)的动作，不接受任意 Python 脚本。

用 Image Kit 的取色动作 `measure` 试建会话。准备好[同版源码与 Node 依赖](#在-node-中绑定程序)，包括 Image Kit，在 `plugins/native-process/` 运行：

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

会话在首次发送时才启动 Python。实际取色前按 [Image Kit 说明](../extensions/image-kit/README.md)准备 Python 和 Pillow，在 `try` 内用 `await session.action(input)` 传入取色参数。

上例由创建者关闭会话。多个使用方要共享进程时，按[取色示例](docs/python.md#用同一个动作比较)交给实例环境管理；进程失联时先[判断请求是否已发送](docs/python.md#复用会话的错误与容量)。
