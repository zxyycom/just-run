# 为什么全局短命令会选错提供方或无法撤销？

在 `c5ee269`，同一源码工具的两个故障可以分别复现。第一个只换创建链接的 JR 入口，第二个只换移除全局绑定的方式。两者都不需要切换 JR 版本。

## 复现条件

Linux x86_64、Node 26.8.2、Bun 1.4.4。每次从仓库运行 `bun run build:node <临时目录>/host`，生成 JR 0.3.0。
在输出的 `node_modules` 中链接仓库已有的四个运行依赖。下文的 `jr`、`global-jr` 分别用 Node 直接运行这份输出的两个 bin。

在独占临时目录隔离用户目录和 `JR_HOME`，准备三个同级目录：

- 在 `stamp/jr.yaml` 声明 `name: stamp`、`version: 1.0.0` 和 `exports: {cli: {stamp: ./main.mjs}}`，脚本输出 `ok global stamp`。
- 在 `app/jr.yaml` 先只导出 `local`，第二次改为 `exports: {cli: {exec: ./exec.mjs}}`，后者输出 `local exec selected`。
- 全局项目使用单独的 `home`。从没有项目清单的临时根目录运行 `global-jr add ./stamp`。

## 对照一：创建入口决定短命令去哪里找 exec

从临时根目录创建链接，直接执行 `JR_HOME/bin/stamp`，每组结束用 `global-jr unlink stamp` 撤销。表内是退出码和实际输出。

| 创建方式 | 项目外 | 项目只导出 local | 项目导出 exec |
| --- | --- | --- | --- |
| `jr link stamp` | 0，全局 stamp | 1，找不到公开命令 exec | 0，`local exec selected` |
| `global-jr link stamp` | 0，全局 stamp | 0，全局 stamp | 0，全局 stamp |

两次创建都返回成功。[链接脚本](../../../plugins/install/install.ts)都设置了 `JR_INVOKED_AS=global-jr`，但记录的启动文件分别是 `bin/jr.js` 和 `bin/global-jr.js`。
[普通包入口](../../../scripts/prepare-node-project.ts)会重新指定调用名，前者让[启动器](../../../plugins/launcher/start.ts)先查最近项目。单看退出码会漏掉误调用。

## 对照二：显式指定全局清单后链接残留

用 `global-jr link stamp` 建好链接。CLI 运行 `global-jr remove stamp --in <全局目录>` 退出 1，提示不能指向全局环境。
用同一个临时 Home，从已链接 Install 的 Manager 源码目录以 Node 调用公开入口：

```js
import { join } from "node:path";
import { manageDependencies } from "@just-run/install";

const consumerManifest = join(process.env.JR_HOME, "jr.yaml");
await manageDependencies("remove", { target: "stamp" }, { consumerManifest });
```

调用成功，声明变为 `plugins: {}`，短命令文件仍在。执行时退出 1，找不到项目依赖；`global-jr unlink stamp` 也退出 1，提示不是 JR 链接。
重新接入原目录后，同一链接再次输出 `ok global stamp`。正常执行 `global-jr remove stamp` 后，链接随绑定一同消失。

[Manager](../../../plugins/manager/target.ts)检查显式目录是否指向全局；[Install](../../../plugins/install/install.ts)按是否传入清单决定是否协调链接，认领源码链接又依赖别名仍在声明中。

## 证据边界

这两组对照使用普通包的生成入口和源码工具。未验证独立 pnpm 安装、包工具、发行直链、Windows 或并发中断。临时目录已回收。
