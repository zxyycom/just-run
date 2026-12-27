# 读取请求，准备本地附件

在终端调用时，先区分[请求文件、标准输入和字符串参数](docs/request-files.md#路径与标准输入)。编写请求命令时，用 `@just-run/inputs/invocation` 读取它们。普通业务值可以直接提交，只有向服务交接本地文件时才需要 `prepareInputs`。

用 Node.js 24.18+，把包名链接到[同版源码](../../docs/development/setup.md#单独消费源码入口)的 `plugins/inputs`。保留相邻的 `contracts`、`dsl` 和 `paths`，在 `dsl`、`inputs` 按锁恢复生产依赖。下面的示例不需要网络客户端或执行器。

## 从参数得到请求

`await readInvocation(target, input)` 返回 `{ request, base, stdin }`。只传文件名或 `"-"` 时，`base` 按[请求来源](docs/request-files.md#相对路径)确定。准备附件时传回同一个 `stdin`，避免重复读流。

传两个字符串则按动作名和原文处理。例如 `await readInvocation("count", "-")` 得到的请求是 `{ run: { $count: "-" } }`，不会读流。

只要文档值时，用同一入口的 `await readCommandInput(file)`。传 `"-"` 读取标准输入，也可用第二个参数 `{ open: () => readable }` 提供自己的流。

## 只交接声明过的附件

在 `plugins/inputs/` 用内存流模拟请求，把本目录的 `jr.yaml` 当作[托管附件](docs/request-files.md#托管附件)。模拟服务只为 `show` 声明了 `/src` 槽位，上传回调只打印摘要和路径。

```sh
node --input-type=module <<'JS'
import { Readable } from "node:stream";
import { readInvocation } from "@just-run/inputs/invocation";
import { prepareInputs } from "@just-run/inputs";

const text = 'run: {$show: {src: {$file: jr.yaml}, label: {$file: "-"}}}';
const { request, base, stdin } = await readInvocation("-", undefined, process.cwd(), {
  open: () => Readable.from([text]),
});
const slots = { show: ["/src"] };
const ready = await prepareInputs(request, slots, async (digest, path) => {
  console.log(digest, path);
}, base, { stdin });
console.log(ready.run.$show);
JS
```

回调只收到一个文件。`src` 变为 `{ sha256, size }`，`label` 仍为 `{ $file: "-" }`。如果把 `src` 也改成 `{ $file: "-" }`，会因请求已占用标准输入而失败。

实际交接时，按目标服务的[槽位表逐层定位附件](../contracts/README.md#找到请求中的本地附件)。表项可以是上例的路径数组，也可以是 `{ slots: ["/src"], opaque: ["/raw"] }`。
槽位表格式错误时，`prepareInputs` 抛出 `@just-run/inputs` 导出的 `InvalidSlots`。缺少目标绑定也会失败，但不属于此类。

- 省略 `base` 只做检查：遇到可达的本地输入就报错，否则返回原请求。
- 核准[读取路径和接收方](../service/docs/requests/files.md#授权本机附件)后才传入 `base`。它只用于定位，不限制文件访问范围。
  `$eagle` 和 `$library` 还需[同名解析器](../service/docs/requests/files.md#从源码客户端补传)。整批通过检查后才读原件，按摘要补件，返回展开后的实际任务和调度，供调用方提交。

即使省略 `base`，请求含 `schedule` 时 `prepareInputs` 也会[检查调度要求](../dsl/README.md#保留调度要求)。此时 DSL 须能解析 `@just-run/execution/policy`。检查[同批前置关系](../execution/docs/scheduling.md#同批前置关系)还需调度内核。
