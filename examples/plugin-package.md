# 从源码联调到插件包

用同一个 `app/` 验证三件事：能把作者的命令改名挂载，能在请求中换掉发送动作，移开作者目录后仍能读到随包文件。只想试前两项，完成[源码联调](#直接引用作者清单)即可。

先[准备 jr 和 global-jr](../docs/installation/start.md#运行-jr)。在现有项目和 pnpm 工作区之外的空目录里，新建相邻的 `stamp/`（提供方）和 `app/`（使用方）。下文路径以这个空目录为起点，命令在各步指定的目录运行。

## 直接引用作者清单

### 声明文本动作

在 `stamp/guide.txt` 写 `v1`，在 `stamp/package.json` 写：

```json
{"name":"stamp","version":"1.0.0","files":["jr.yaml","act.mjs"]}
```

将以下函数保存为 `stamp/act.mjs`。`route` 先整理文本，再把结果交给使用方选定的动作：

```js
import { readFileSync } from "node:fs";
export const echo = ({ text }) => text.trim().toUpperCase();
export const route = (input, ctx) => ctx.call(input.via, echo(input));
export const guide = () => readFileSync(new URL("./guide.txt", import.meta.url), "utf8").trim();
```

### 公开入口与契约

`stamp/jr.yaml` 公开命令树和两个动作。版本取自包清单，回调的实参和返回值共用同一份契约：

```yaml
name: stamp
version: ./package.json#/version
resources: [./guide.txt]
defaultAction: route
defs:
  text: {type: string, minLength: 1}
exports:
  cli:
    stamp:
      commands:
        echo <text>:
          call: $echo
          examples: [{text: " hello "}]
        guide: ./act.mjs#guide
  actions:
    echo: {module: ./act.mjs#echo, resultSchema: $/defs/text}
    route:
      module: ./act.mjs#route
      callbacks:
        /via: {schema: $/defs/text, resultSchema: $/defs/text}
```

### 挂载命令并选择回调

在 `app/offline.mjs` 写两个离线发送动作：

```js
export const a = s => "a:" + s;
export const b = s => "b:" + s;
```

在 `app/jr.yaml` 中给提供方取别名 `lib`，将它的 `stamp` 命令树挂到 `review check`：

```yaml
plugins:
  lib: ../stamp/jr.yaml
  a: ./offline.mjs#a
  b: ./offline.mjs#b
exports:
  cli:
    review:
      commands:
        check: lib#cli/stamp
```

在 `app/send.yaml` 用 `$lib` 调用默认动作 `route`，用 `via` 选择发送动作。`{}` 是占位，实参由 `route` 提供。

```yaml
run: {$lib: {text: " hello ", via: {$a: {}}}}
```

### 核对来源和结果

在 `app/` 执行：

```sh
global-jr project info lib --project .
jr review check echo --help=cli
jr review check echo " hello "
jr review check guide
global-jr preview send.yaml
global-jr run send.yaml
```

源码联调时，`directory` 指向作者目录 `stamp/`。帮助中的示例应为 `jr review check echo " hello "`，执行得到 `HELLO`。`guide` 输出 `v1`，请求的 `result` 是 `a:HELLO`。

1. 在 `send.yaml` 中只把 `$a` 换成 `$b`，再运行请求得到 `b:HELLO`。把默认动作 `$lib` 写全为 `$lib.route`，结果不变。
2. 把 `stamp/guide.txt` 改成 `v2`，不改版本号。在 `app/` 重跑 `jr review check guide`，应读到 `v2`。

## 保留别名，换成插件包

准备 [pnpm 11.9.0、Bun 和 tar](../docs/distribution/package.md#交付可组合的插件包)。下面保留 `lib`，所以挂载和请求都不用改。

1. 在 `stamp/` 运行 `global-jr pack ../stamp.tgz`。
2. 给 `app/` 增加 `package.json`（内容为 `{"private":true}`），把 `app/jr.yaml` 中的 `lib` 一行换成 `lib: {package: stamp}`。在 `app/` 执行 `global-jr add ../stamp.tgz --project .`。
3. 将作者目录 `stamp/` 临时改名。回到 `app/`，重跑[上面的命令](#核对来源和结果)。这次 `directory` 指向已安装的包，`source` 为 `pnpm:stamp`，`packageVersion` 为 `1.0.0`。
4. 核对帮助和命令路径不变，`guide` 仍读到 `v2`，请求仍返回 `b:HELLO`。

## 只交付独立命令

在已换成插件包的 `app/` 里运行 `global-jr build ../mini`。把 `mini/` 中的 `review.mjs` 和 `guide.txt` 一起复制到另一个空目录，在新目录中断网验证：

```sh
node review.mjs check guide
```

应输出 `v2`。这里交付的是 `review` 命令树，不含使用方单独运行的 `send.yaml`；需要把回调也打进去时，见[固定组合](../docs/distribution/composition.md#在固定组合中传入回调)。
