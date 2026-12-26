# 将 JR 或应用打成离线安装包

接收方只有兼容的 Node.js 24.18+ 时，可交付一个自带安装入口的 `.install.mjs`。用本地包[安装到指定目录](docs/directory.md#选择安装来源)无需联网或 pnpm。已有安装时，可先[只读核对](#只读核对已有安装)，再[原地升级](docs/directory.md#在原位置升级)。

若对方要把工具作为依赖接入已有项目，改选[插件包](../build/docs/package.md#交付可组合的插件包)。

## 选择打包入口

先准备[完整 JR 构建目录和应用资源](docs/directory.md#制作应用包)，核对[目标平台](docs/directory.md#目标平台与可移植性)。确认分发内容和输出位置获准后再打包：

- **终端或 JR 请求**：按[离线打包参数](../distribution/README.md#用已有制品制作离线包)运行 `global-jr bundle` 或调用 `$builder.build`。命令可由作者接管，动作直接用内置实现，返回的 `path` 指向交付包。
- **Node**：从 `@just-run/delivery` 导入 `bundle`，用 `await bundle(out, { jr, directory })` 打包。省略 `directory` 只交付 JR。返回的 `file` 是交付包的绝对路径。

## 只读核对已有安装

`@just-run/delivery` 使用[同版源码链接](../../docs/development/setup.md#单独消费源码入口)。手动链接时，确保 Declarations 能解析 `@just-run/cli`。`/install` 和 `/start` 是给构建器定位的脚本入口，检查安装时只导入 `/verify`。

准备好各包依赖后，在 `plugins/delivery/` 运行，把路径换成含 `manifest.json` 的安装根：

```sh
node --input-type=module - /path/to/app <<'JS'
import { verifyInstallation } from "@just-run/delivery/verify";
console.log(await verifyInstallation(process.argv[2]));
JS
```

通过时返回 `kind`（`jr` 或 `app`）、`name` 和 `version`。受管文件缺失或被修改会报错。校验不[启动应用或检查现场配置](docs/directory.md#启动接入和调整)。安装或升级须另获目标目录的写入授权。
