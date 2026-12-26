# 读取请求，准备本地附件

编写请求命令时，用 `@just-run/inputs/invocation` 读取参数或文档。客户端需要向服务交接本地文件时，再用 `@just-run/inputs` 的 `prepareInputs`。普通业务值可以直接提交。

用 Node.js 24.18+，把包名链接到[同版源码](../../docs/development/guide.md#单独消费源码入口)的 `plugins/inputs`。保留相邻的 `contracts`、`dsl` 和 `paths`，在 `dsl`、`inputs` 按锁恢复依赖。

## 从参数得到请求

`await readInvocation(target, input)` 返回 `{ request, base, stdin }`。`base` 是附件相对路径的基准目录。
只传文件名时，以请求文件所在目录为准；只传 `"-"` 时，从标准输入读请求，以调用目录为准。

传两个字符串则按动作名和原文处理。例如 `await readInvocation("count", "-")` 得到的请求是 `{ run: { $count: "-" } }`，不会读流。见[输入方式](../../docs/execution/inputs.md#路径与标准输入)。

## 只交接声明过的附件

在 `plugins/inputs/` 用内存流模拟请求，把本目录的 `jr.yaml` 当作附件。模拟服务只为 `show` 声明了 `/src` 槽位，上传回调只打印摘要和路径。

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

实际交接时，使用目标服务的槽位声明。`base` 不限制文件访问范围，核准[读取路径和接收方](../../docs/hosting/files.md#授权本机附件)后才传入。省略它时，遇到需要读取的本地输入会报错。由回调完成补件，再由调用方提交返回的请求。

请求含 `schedule` 时，`prepareInputs` 会先检查调度要求。此时 DSL 须能解析 `@just-run/execution/policy`。检查[同批前置关系](../../docs/execution/scheduling.md#同批前置关系)还需调度内核。
