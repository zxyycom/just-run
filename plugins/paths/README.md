# 检查路径和包名，按路径加锁

要记录输出目录下的文件名，用 `relativeWithin(root, file)` 取相对路径。它能区分 `out` 的子路径和名字同样以 `out` 开头的相邻目录。

`@just-run/paths` 只用 Node.js 内置模块。其他项目用 `link:` 将包名指向[同版源码](../../docs/development/setup.md#单独消费源码入口)的 `plugins/paths`。用 Node.js 24.18+ 在该目录试算，无需创建文件：

```sh
node --input-type=module <<'JS'
import { resolve } from "node:path";
import { relativeWithin } from "@just-run/paths";

const root = resolve("out");
console.log(relativeWithin(root, resolve("out", "note.json")));     // note.json
console.log(relativeWithin(root, root) === "");                    // true
console.log(relativeWithin(root, resolve("out-old", "note.json"))); // undefined
JS
```

根目录本身返回空字符串，越界或跨盘返回 `undefined`。如果允许根目录本身，用 `=== undefined` 判断越界，不能只看真假。

## 检查磁盘上的路径

`relativeWithin` 按当前平台的路径规则计算，不访问文件系统，也不解析符号链接。在可信根目录下检查文件时，从包根导入下面两个函数，从 `node:path` 导入 `dirname`：

1. 对父目录调用 `await checkDirectory(dirname(file), root)`。它从根目录起逐层检查，越界或遇到符号链接、非目录就报错；遇到缺失的目录则停止，不会创建目录。
2. 调用 `await regularFile(file)` 检查末项。普通文件返回文件状态，缺失返回 `undefined`，符号链接或目录会报错。单用它不会检查父目录链。

检查只反映当时的状态。调用方仍须决定允许访问的范围；若其他进程能在检查后替换路径，这些检查不能保证后续读写仍在根内。

## 检查包名

JR 把包名和设置标识用作路径。已有字符串时，用 `checkPackageName` 检查名称，第二个参数指定出错时显示的字段名：

```js
import { checkPackageName } from "@just-run/paths";

checkPackageName("@lab/stamp", "settings.id");
```

接受单名或 `@作用域/包名`，总长不超过 214 个字符。作用域和包名可用英文字母、数字、`_`、`~`、`-` 和 `.`，点只能出现在中间。各平台都排除设备名，包括带扩展名的写法。

上例通过。换成 `@lab/stamp@1` 或 `@lab/CON.txt` 会抛错并指出 `settings.id`。从清单读取未知类型的包名时，用 [Sources 的 `packageName`](../sources/README.md#检查包绑定中的名称) 先检查非空字符串。

## 选用其他文件操作

`@just-run/paths/location` 的 `address(parent, ref)` 按父文件或 HTTPS 地址解析引用，不限制在原目录内。

读写文本用 `/text`，计算文件内容摘要用 `/fingerprint` 的 `fileSha256`。

## 按路径加锁

从 `@just-run/paths/lock` 导入 `lockStore` 和 `isLockConflict`。用 `const lock = await lockStore(file)` 申请锁，缺失的父目录会自动创建。
取得锁后，在 `finally` 里 `await lock.unlock()`。

`lock.path` 由父目录的真实路径和文件名组成。锁只协调在本机使用同一路径申请锁的调用方，不阻止直接读写文件。

再次申请同一路径会失败，`isLockConflict(error)` 返回 `true` 表示锁端点已被占用。释放后可重新申请。由调用方决定是否等待，其他错误按原原因处理。
