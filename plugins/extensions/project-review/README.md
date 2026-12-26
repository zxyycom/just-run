# 审阅项目依赖

准备单独交付项目时，用只读动作 `review` 查目录外引用、未声明的包和需要人工核实的依赖。
它不会修改目标项目，也不根据提示阻止构建。

在使用方的 `jr.yaml` 中绑定本插件和 Declarations，路径换成本机位置：

```yaml
plugins:
  audit: {module: ./tools/project-review/jr.yaml, dev: true}
  query: {module: ./tools/declarations/jr.yaml, dev: true}
```

保存以下请求为 `review.yaml`，将 `invocation` 的值换成待查清单的绝对路径。
在使用方目录执行 `global-jr run review.yaml`。这个请求只核对展开后的声明，不分析导入。

```yaml
run:
  $audit.review:
    invocation: /work/tool/jr.yaml
    references: {$query.references: {}}
```

`references` 接收 `{file}`。本地依赖清单的引用用 `kind: manifest` 表示。
`review` 也将旧版 Declarations 返回的 `kind: project` 按清单引用处理。

## 补查实现

**只对受信源码启用。** 需要本机 Bun。补查加载表达式还需要构建插件能加载 TypeScript 7 及本平台的编译器。
随版动作从其所在目录向上查找 TypeScript，不按受查项目的路径加载编译器。
将构建插件绑定为 `builder`，
在上面请求的 `references` 同级增加：

```yaml
    imports: {$builder.imports: {}}
```

`imports` 接收 `{root, files}`，每个 JS/TS 入口只分析一次：

- JR 声明的项目内模块按声明用途追踪。
- 本项目 `package.json` 精确导出的实现按 `runtime` 追踪，类型声明（如 `.d.ts`）留给消费方编译验证。

**`root` 限定报告来源，Bun 仍可能读取目录外源码。** 报告只统计项目内文件发出的导入。
分析过程不执行入口模块或资源生成器，也不安装依赖。

## 读报告

`file` 是所查清单。`analyzed` 表示是否选择了导入分析；没有适用入口或分析失败时也可能为真。

- `outside`：`from` 是展开后的清单字段或发出导入的文件，`target` 是目录外路径。
  声明路径越界或链接指向目录外都会提示。即使末端文件缺失，已知目录也能表明越界。
- `undeclared`：`from` 指出引用位置，`package` 是当前用途缺少声明的包名。按包名核对子路径；有 `exports` 的包引用自身不算外部依赖。
- `internal`：相对导入越界后，目标文件不在目标包的精确导出中。这条引用也保留在 `outside`。
- `unexported`：已声明的包或自身引用使用了未公开的根入口或子路径。导出表取自引用方自身或其 `node_modules` 中的包清单。
- `unknown`：按 `file` 和 `reason` 补查。例如项目内引用缺失、无法确定包名、
  缺少包清单、动态加载或构建分析失败。无法核实不等于已经越界或漏声明。
  同一文件可以有多种原因，同类原因只列一次。

除 `unknown` 外，`phase` 区分普通绑定与公开入口（`runtime`）、构建入口与资源（`build`）、
作者命令和开发绑定（`dev`）。阶段沿导入传播，同一模块可能服务多个阶段。
开发绑定默认不交付，仍可正常调用。

### 固定解析和动态加载

例如从 `node:module` 具名导入 `createRequire`，再用 `const load = createRequire(import.meta.url)` 创建加载器：

- `const path = load.resolve("tool/api")`：按来源文件的用途核对 `tool` 的声明和 `./api` 的导出。
- `load(path)`：即使上面两项都通过，这次加载仍记入 `unknown`。请在交付环境核实实际加载的文件和版本。

### 如何核对包声明

JR 清单中的包绑定查项目根的 `package.json`。JS/TS 导入从发起文件向上找最近的 `package.json`，查到受审项目根为止。
例如子包导入 `dep` 时，子包须自行声明；父包和子包各自的声明只对本包生效。

运行用途接受 `dependencies`、
`optionalDependencies` 和 `peerDependencies`，构建和开发也接受 `devDependencies`。

### 如何核对导出

补查导入时，只识别字符串入口和全部由普通路径组成的精确 `exports` 映射。
例如 `{"./api":"./src/public.js"}` 公开了一个子路径和对应的文件：

- 导入 `dep/api` 按键 `./api` 核对；即使文件存在，`dep/src/public.js` 也不是这里声明的子路径。
- 相对导入按目标文件所在目录向上查找最近的包清单，不借用受查项目的共同上级清单。
  导入 `../dep/src/public.js` 仍是目录外引用，但不是内部文件引用。

包子路径缺少可读的导出表、遇到条件映射、通配符或带 `..` 时记入 `unknown`。
导入包名本身时，只在精确导出表缺少 `.` 时提示根入口未导出。
本项目的条件或模式导出、缺失的导出文件及指向项目外的链接会提示待核实，不作为入口。

报告为空也不能证明项目独立可用。文件读取、外部程序和运行时生成的路径仍要在移走作者源码后用实际制品复跑。

## 接到作者命令

在 `commands` 中将 `boundaries` 指向这份请求，把清单路径改为 `invocation: {$input: {}}`。
此时 JR 传入 `{file, args}`。默认查当前清单，也可传一个项目目录或清单路径。
旧请求的 `project` 槽位仍可读取，不会自动改写。它和 `invocation` 不能同时指定。

作者命令同时需要 `imports` 回调和 `--imports` 参数才查导入。例如在 JR 源码仓库执行：

- `bun run boundaries plugins/cli` 只查声明。
- `bun run boundaries plugins/cli --imports` 再查导入。
