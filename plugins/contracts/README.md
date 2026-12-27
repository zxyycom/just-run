# 区分普通数据和嵌套调用

要在预览里列出动作输入中的嵌套调用，先看动作声明了哪些[槽位](../actions/docs/contracts.md#动作字段)。同样的 `{ $read: "note" }`，放在普通槽位里表示调用，放在槽位外就是数据。

其他项目用 `link:` 将 `@just-run/contracts` 指向[同版源码](../../docs/development/setup.md#单独消费源码入口)的 `plugins/contracts`。在该目录可用 Node.js 24.18+ 直接试，无需 Ajv：

```sh
node --input-type=module <<'JS'
import { asJson } from "@just-run/contracts/json";
import { nested } from "@just-run/contracts/slots";

const input = asJson({
  title: { $read: "note" },
  metadata: { $read: "note" },
}, "input");
const calls = nested({ slots: ["/title"] }, input);
console.log(calls.size, calls.get(input.title)?.action); // 1 read
console.log(calls.has(input.metadata));                 // false
JS
```

`asJson` 复制可保存的 JSON 值，不解释动作名。把 `title` 改成 `undefined` 会在 `input/title` 报错。同一入口的 `digest(value)` 计算 JSON 摘要，忽略对象键的顺序，保留数组顺序。

`nested` 返回以输入中的表达式对象为键的 `Map`，不执行动作。改用 `title: "笔记"` 直接传值，`calls.size` 就是 0。

[回调](../actions/docs/binding.md#回调参数)由 `callbacks` 声明，用 `{ $read: {} }` 占位，调用时才传实参。

## 找到请求中的本地附件

拿到目标服务的槽位表后，用 `readSlots` 转成按动作名索引的 `Map`。用同一张表[展开任务](../dsl/README.md#保留调度要求)并定位附件。下面直接给出展开后的任务，无需连接服务：

```sh
node --input-type=module <<'JS'
import { readSlots, visitLocalInputs } from "@just-run/contracts/local-inputs";

const input = { via: { $inner: { src: { $file: "a" } } }, label: { $file: "b" } };
const tasks = [{ id: "one", action: "show", input, sources: {} }];
const registry = readSlots({ show: ["/via/$inner/src", "/via"], inner: ["/src"] });
visitLocalInputs(tasks, registry, ({ kind, value }) => console.log(kind, value));
JS
```

只输出 `file a`。`label` 在槽外。`via` 调用 `inner` 后，`src` 只看 `inner` 的声明。把 `inner` 改成 `[]` 就没有输出，交换父槽位的顺序也一样。删掉 `inner` 表项则因无法确认绑定而报错。

- **槽位表**：每项是路径数组，或同时给出两组路径，如 `{ slots: ["/src"], opaque: ["/raw"] }`。表的格式无效时，`readSlots` 抛出 `InvalidSlots`。
- **识别范围**：`visitLocalInputs` 用 `nested(binding, input, "nearest")` 逐层查找 `$file`、`$eagle` 和 `$library`，不读文件。
  任务根的 `$file` 仍是动作名。直接调用 `nested(binding, input)` 会检查传入的全部槽位。

[Remote](../service/remote/README.md#按值提交新请求) 据此拒绝本地输入；获准交接时用 [Inputs](../inputs/README.md#只交接声明过的附件)。

## 只处理值或检查模块

- 从 `@just-run/contracts/values` 导入 `child`、`jsonPointer` 和类型 `Json`。
  `child("", "a/b~c")` 得到槽位路径 `/a~1b~0c`，`jsonPointer({ "a/b~c": 3 }, "#/a~1b~0c", "ref").value` 得到 `3`。
- 检查模块的默认导出和钩子时，从 `@just-run/contracts/plugin` 导入 `checkPlugin`。
  `checkPlugin({ default: () => 3 }, "count")` 通过；加上 `key: 1` 会指出 `count` 的 `key` 必须是函数。校验输入或结果用 [Schema](../schema/README.md)。

包根导出值工具和 `Json`、`Task`、`Binding` 等类型。
`@just-run/contracts/bindings` 提供 `readBindingOptions`，也转导 `/plugin` 的 `checkPlugin` 和 `OptionalPackageMissing`。
