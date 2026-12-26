# 查询 JS/TS 模块导入

要查入口模块直接或间接导入了什么，将[随版构建插件](../../distribution/README.md#核对动作来源和项目版本)绑定为 `builder`，调用 `$builder.imports`。只查清单中的文件和包，改用 [`references`](../../declarations/README.md#引用查询的范围)。

只对受信源码启用。需要本机 Bun 生成导入图。补查加载表达式还需要构建插件所在环境的 TypeScript 7 和对应平台编译器。缺少编译器时，报告保留 Bun 找到的导入，对需要补查的文件标记未知。

## 选择入口

例如，在工具项目中保存以下请求为 `imports.yaml`，将两处绝对路径换成实际路径，运行 `global-jr run imports.yaml`。查看回执首项的 `result`。

```yaml
run:
  $builder.imports:
    root: /work/tool
    files: [/work/tool/src/main.ts]
```

- `root` 是项目根目录的绝对路径，限定报告中发出导入的文件。
- `files` 是入口文件绝对路径数组。传空数组时，两项结果都为空，不启动 Bun。

动作拒绝相对路径。Bun 解析本地依赖时仍可能读取目录外的文件，`root` 不是读取沙箱。
动作禁用构建宏和自动安装，不执行入口模块或作者动作。临时构建输出在分析结束后清理。

## 解读结果

返回 `{ imports, unknown }`。同一个文件可以同时出现在两项中。

`imports` 的每项有来源文件绝对路径 `from` 和导入说明符 `spec`：

- 本地模块另有目标绝对路径 `to`。
  例如 `src/main.ts` 导入 `./lib` 时，`to` 可以指向 `src/lib.ts`。
  如果目标在目录外，仍保留这条导入，但不列出该目标发出的导入。
- 外置包保留包名和子路径，没有 `to`。这不能证明包已安装或已声明。
- Node 内置模块和类型专用导入不计入运行依赖。

`unknown` 的每项有文件绝对路径 `file` 和不含源码的原因 `reason`。
变量加载、未解析的相对路径和外置的文件 URL 记在来源文件上。
其他已观察到的导入仍保留。
入口构建失败或 Bun 不可用时，受影响的入口记为未知，不返回含源码的构建诊断。

### 工具依赖

从 `node:module` 或 `module` 具名导入 `createRequire`（可改名）时，可以直接调用
`createRequire(import.meta.url)` 返回的加载器，也可以先存入 `const`。加载或解析的包名是字符串字面量时，报告保留包名和子路径。

```js
import { createRequire } from "node:module";
const load = createRequire(import.meta.url);
const path = load.resolve("tool/api", { paths: [import.meta.dirname] });
load(path);
```

这里的 `tool/api` 进入 `imports`。搜索选项不改变请求的包名，但会影响选中的文件。
分析不会执行这段代码，所以 `load(path)` 仍记入 `unknown`。
如果改用 `createRequire(base)`，即使包名固定，也只记待查。

构建报告不覆盖所有运行时分支和文件读写。`unknown` 为空也不能证明项目可以独立交付。
要按用途核对目录边界和包声明，见[项目审阅插件](../../extensions/project-review/README.md)。
