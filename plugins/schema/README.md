# 校验动作输入和结果，预检展开后的任务

已有 JSON 值时，按[动作契约](../actions/docs/contracts.md#动作字段)校验输入或结果。输入里还有待取值的嵌套调用时，改用[任务预检](#预检带槽位的任务)。

在 `plugins/schema` 按锁恢复 Ajv 和指向相邻 `contracts` 的链接，用 Node.js 24.18+ 分别运行两例。其他项目用 `link:` 将 `@just-run/schema` 指向这个[同版源码目录](../../docs/development/setup.md#单独消费源码入口)。

## 校验已有的值

从包根导入校验函数，TypeScript 也可从这里导入 `Contract` 类型。`validate` 直接检查传入的值，不把 `$read` 等字段解释为调用。

```sh
node --input-type=module <<'JS'
import { checkSchemas, validate } from "@just-run/schema";

const count = {
  schema: { type: "string", minLength: 1 },
  resultSchema: { type: "integer", minimum: 0 },
};
checkSchemas(count, "count");
validate(count, "schema", "Hi", "count 输入");
validate(count, "resultSchema", 2, "count 结果");
console.log("校验通过");
JS
```

`checkSchemas` 检查输入、结果和回调契约能否编译，只接受同步 Schema。`validate` 按指定契约校验值，未声明该契约时跳过。两者都在失败时抛错。

示例输出“校验通过”。把结果改成字符串 `"2"`，错误会标明 `count 结果` 和 `resultSchema`。

## 预检带槽位的任务

将[展开后的任务](../dsl/README.md#核对变体覆盖了哪个值)和按动作名索引的绑定声明交给 `@just-run/schema/preflight`。已有这两项时，预检无需 DSL、执行器或动作实现。

```sh
node --input-type=module <<'JS'
import { preflight } from "@just-run/schema/preflight";

const bindings = new Map([
  ["print", {
    version: "1", slots: ["/text"],
    schema: { type: "object", properties: { text: { type: "string" } } },
  }],
  ["read", { version: "1", schema: { type: "string" } }],
]);
const task = { id: "a", action: "print", input: { text: { $read: "note" } }, sources: {} };
preflight([task], bindings);
console.log("预检通过");
JS
```

预检会检查 `read` 的绑定和输入，`"note"` 改成数字就会报错。预检不执行 `read`；运行时[取用槽位](../actions/docs/binding.md#嵌套调用与复用)后才知道返回值能否作为 `print` 的字符串。

若要列出因可选包缺席而[未验证的回调](../actions/docs/binding.md#回调参数)，用同一入口的 `preflightWithWarnings([task], bindings)`，没有警告时返回 `undefined`。
