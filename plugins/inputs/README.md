# 读取请求，准备本地附件

在终端调用时，先区分[请求文件、标准输入和字符串参数](docs/request-files.md#路径与标准输入)。编写请求命令时，用 `@just-run/inputs/invocation` 读取它们。普通业务值可以直接提交，只有向服务交接本地文件时才需要 `prepareInputs`。

用 Node.js 24.18+，把包名链接到[同版源码](../../docs/development/setup.md#单独消费源码入口)的 `plugins/inputs`。保留相邻的 `contracts`、`dsl` 和 `paths`，在 `dsl`、`inputs` 按锁恢复依赖。

## 从参数得到请求

`await readInvocation(target, input)` 返回 `{ request, base, stdin }`。只传文件名或 `"-"` 时，`base` 按[请求来源](docs/request-files.md#相对路径)确定。准备附件时传回同一个 `stdin`，避免重复读流。

传两个字符串则按动作名和原文处理。例如 `await readInvocation("count", "-")` 得到的请求是 `{ run: { $count: "-" } }`，不会读流。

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

实际交接时，使用目标服务的槽位声明。`base` 不限制文件访问范围，核准[读取路径和接收方](../service/docs/requests/files.md#授权本机附件)后才传入。省略它时，遇到需要读取的本地输入会报错。由回调完成补件，再由调用方提交返回的请求。

请求含 `schedule` 时，`prepareInputs` 会先检查调度要求。此时 DSL 须能解析 `@just-run/execution/policy`。检查[同批前置关系](../execution/docs/scheduling.md#同批前置关系)还需调度内核。
