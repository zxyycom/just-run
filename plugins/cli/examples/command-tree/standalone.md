# 把笔记函数做成独立的 Node 命令

[notes.mjs](notes.mjs) 用 `@just-run/cli/tree` 的 `runCommand` 解析参数、生成帮助，匹配成功后直接调用 [count](text.mjs)。
用 Bun 构建和用 Node 运行都不需要安装 JR、Runtime 或调度内核。
交给使用者的是一个 `notes.mjs` 文件，目标机只需 Node.js 24.18+。

## 从源码准备命令

作者另需 pnpm 11.9.0 和 Bun。`@just-run/cli/tree` 是源码包的公开导出，不在 `cli.command` 动作的构建产物中。

在仓库外新建空目录 `author/`。从同版源码的 `plugins/` 复制 `cli`、`contracts`、`inputs`、`dsl`、`paths` 五个目录，保留并排布局和锁文件，不复制 `node_modules`。

在 `author/` 中执行以下命令。包间的 `link:` 只建立链接，所以逐包恢复生产依赖；`paths` 没有依赖。

```sh
for pkg in contracts dsl inputs cli; do
  pnpm --dir "$pkg" install --prod --frozen-lockfile --ignore-workspace --ignore-scripts
done
mkdir app
cp cli/examples/command-tree/notes.mjs cli/examples/command-tree/text.mjs app/
cd app
printf '%s\n' '{"private":true,"dependencies":{"@just-run/cli":"link:../cli"}}' > package.json
pnpm --dir . install --prod --ignore-workspace --ignore-scripts
node notes.mjs count "  Notes  "
```

应输出 `5`。`writeTerminal` 将结果中的标准输出、标准错误和退出码交给进程。

换成自己的函数时，修改导入、[签名](../../README.md#签名与选项)和 `invoke`。
`runCommand` 把 `call` 的值、解析出的具名对象和 CLI 上下文传给 `invoke`。这里只有一个目标，直接把 `{text: "  Notes  "}` 交给 `count`。

## 只交付一个文件

仍在 `app/` 中构建。只把输出文件复制到 `author/` 之外的新目录：

```sh
bun --no-install build ./notes.mjs --target=node --format=esm --outfile=dist/notes.mjs --metafile=inputs.json
mkdir ../../reader
cp dist/notes.mjs ../../reader/
cd ../../reader
```

现在可以移开 `author/`，在 `reader/` 里试跑：

```sh
node notes.mjs count --help=cli
node notes.mjs count "  Notes  "
node notes.mjs count
```

帮助应给出第二条命令；计数输出 `5`。最后一条缺少文本，标准输出为空，用法写到标准错误，退出码为 `2`。

要检查构建依赖，查看 `app/inputs.json` 的 `inputs`。应有入口、命令树和业务模块，不应有执行器或调度内核。

已有 JR 构建环境时也可改用 `global-jr build`：在 `app/` 新建 `jr.yaml`，只声明脚本入口，然后在该目录构建。

```yaml
exports: {cli: {notes: ./notes.mjs}}
```

同样只交付 `dist/notes.mjs`。编入的模块见 `dist/build.json` 的 `files["notes.mjs"].inputs`。

## 何时交给 JR 执行

直接调用不会读取动作契约，`node notes.mjs count ""` 输出 `0`。
要应用动作契约，另取[笔记清单](jr.yaml)和 [text.mjs](text.mjs) 放到同一空目录。保留 `$count` 目标，给 `exports.actions.count` 加上以下字段：

```yaml
schema: {type: object, properties: {text: {type: string, minLength: 1}}}
```

在副本目录执行 `jr notes count "  Notes  "` 仍输出 `5`，但 `jr notes count ""` 校验失败，退出码为 `1`。

若把 JR 命令树的目标改为 `./text.mjs#count`，JR 不套用 `$count` 的契约，但仍会提供动作上下文。独立脚本只把输入传给函数。
