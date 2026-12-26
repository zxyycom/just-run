# 将 JR 或应用打成离线安装包

接收方只有兼容的 Node.js 24.18+ 时，可交付一个自带安装入口的 `.install.mjs`。用本地包[安装到指定目录](../../docs/installation/directory.md#选择安装来源)无需联网或 pnpm。若对方要把工具作为依赖接入已有项目，改选[插件包](../../docs/distribution/package.md#交付可组合的插件包)。

## 选择打包入口

先用 [`global-jr`](../../docs/installation/start.md#运行-jr) 的 `bundle --help=cli` 核对参数。默认实现需要 `out` 指向新文件，`--jr` 指向含 `build.json` 和全部资源的**完整 JR 构建目录**，不能用安装目录代替。只交付 JR 时这两项就够了。

应用另用 `--in` 选受信的项目目录，`--config` 可指定相对项目根的服务默认配置。清单须有名称和精确版本，资源中不要放凭据或现场状态。

有 JR 发行依赖时，先按 `jr.lock` 备齐制品。有 `package.json` 时，打包机还要准备 pnpm 11.9.0、[独立锁和离线生产依赖](../../docs/installation/directory.md#准备生产依赖)。分析 JS 模块需要 Bun。

确认分发内容和输出位置获准后再打包：

- **终端**：[`global-jr bundle`](../../docs/installation/directory.md#制作应用包) 会优先执行 `--in` 所选项目声明的 `commands.bundle`。
- **JR 请求**：将[随版构建插件](../../docs/distribution/build.md#在请求中选择构建目标)绑定为 `builder`。给 `$builder.build` 传 `target: bundle`、`out`、`jr`，应用另传 `directory`。动作直接用内置实现，返回的 `path` 指向交付包。
- **Node**：从 `@just-run/delivery` 导入 `bundle`，用 `await bundle(out, { jr, directory })` 打包。省略 `directory` 只交付 JR。返回的 `file` 是交付包的绝对路径。

## 只读核对已有安装

`@just-run/delivery` 使用[同版源码链接](../../docs/development/guide.md#单独消费源码入口)。手动链接时，确保 Declarations 能解析 `@just-run/cli`。`/install` 和 `/start` 是给构建器定位的脚本入口，检查安装时只导入 `/verify`。

准备好各包依赖后，在 `plugins/delivery/` 运行，把路径换成含 `manifest.json` 的安装根：

```sh
node --input-type=module - /path/to/app <<'JS'
import { verifyInstallation } from "@just-run/delivery/verify";
console.log(await verifyInstallation(process.argv[2]));
JS
```

通过时返回 `kind`（`jr` 或 `app`）、`name` 和 `version`。受管文件缺失或被修改会报错。校验不启动应用，也不检查现场配置。安装或[原地升级](../../docs/installation/directory.md#在原位置升级)须另获目标目录的写入授权。
