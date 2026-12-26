# 随项目交付资源

在 `jr.yaml` 顶层用 `resources` 声明运行和阅读所需的文件。要让用户从[安装目录](../../../docs/composition/tools.md#查阅本机文档)离线阅读，把 `README.md` 放在项目根目录，按相对路径带上文档、示例清单、请求和模块。

- [插件包 `pack`](package.md) 在作者端处理映射和生成动作，将资源补入压缩包。与 pnpm 已收录文件同路径时，内容必须一致。纯 Node 库用清单准备资源时，[显式选择模块入口](package.md#给同一实现增加-jr-动作)。
- [独立构建 `build`](artifacts.md#构建与发布) 将项目和实际用到的提供方资源写入输出目录，`build.json` 的 `resources` 记录路径和 SHA-256。`publish` 保留目录结构和摘要。

## 列文件、调整路径或生成内容

以下三种写法用于 `build` 和 `pack`。[制作离线应用包](../../delivery/docs/directory.md#制作应用包)时，应用清单用路径数组。

**保持原路径**时，列出项目内的文件和目录。目录会递归收集，发布前核对其中的文件：

```yaml
resources: [./README.md, ./docs/usage.md, ./images/]
```

**调整路径**时，用 `resources: ./resources.yaml` 指向一份 YAML 或 JSON 映射。键是包内路径，值是相对项目根的源路径。要原样交付映射文件本身，写 `resources: [./resources.yaml]`。

```yaml
README.md: ./docs/start.md
assets/logo.png: ./images/logo.png
```

**按版本生成内容**时，用 `resources: {call: ./resources.ts#prepare}` 指定受信的构建动作。例如：

```ts
export function prepare({ version }: { version: string }) {
  return {
    "README.md": { content: "# Notes " + version + "\n" },
    "assets/logo.png": "./images/logo.png",
  };
}
```

动作接收 `{root, version}`（项目根目录和版本），返回包内路径到源路径或 `{content: 字符串}` 的映射。二进制先在项目内生成文件，再返回路径。[从作者目录安装](../../install/docs/releases.md#从作者目录安装)也执行资源准备动作；安装发行清单只取已生成的文件。

三种写法都需遵守以下路径约束：

- 源文件和目录须在项目内，路径不用 `..`，不经符号链接。将 `build` 输出放在独立目录，避开源码和资源。用 `pack` 时把最终压缩包放在递归收集的资源目录之外。
- 包内路径用正斜杠分隔。避免大小写冲突、文件与目录同名，以及占用入口文件、`build.json` 或包根的 `jr.yaml`、`jr.lock`。

## 模块与资源定位

`pack` 和默认 mini 构建需要能静态确定随包交付的模块。优先写静态 `import`；`import()` 和 `require()` 用字面量路径。

可先[查询模块导入](imports.md)，但查到依赖不代表能编入制品。构建会拒绝 `createRequire`、无法确定目标的动态加载，以及合并后会固化作者机路径的本地 `require.resolve()`。

宿主可以用 `node:url` 的 `pathToFileURL(file).href` 加载调用方提供的文件。这种文件是运行时输入，不是要打进 mini 的运行库。

合并模块可能改变资源的相对位置。按输出布局声明 `resources`，再选择读取方式：

- **转换 JR 绑定**：`pack` 时只在入口同目录的模块使用 `import.meta`。见[读取 guide.txt 的示例](../../../examples/plugin-package.md#从源码联调到插件包)。
- **编译 TypeScript Node 库**：入口本身也可能移动。构建器拒绝用 `import.meta.url` 定位资源，可在构建前内联数据。
- **默认 mini 构建**：只在项目或实际提供方根目录的模块使用 `import.meta`。

## 核对公开资源

帮助、选项默认值和示例都对外公开，只写可公开的内容。核对打包或构建结果中的实际清单，再按[查询结果](../../manager/docs/query.md#读取查询结果)中的 `resourceRoot` 和 `resources` 从交付目录读文件。

- **文档**：要能查到[阅读入口](../../declarations/README.md#阅读入口)，把项目根的 `README.md` 本身列为资源来源。上面两例改用其他来源或生成同名内容，不能据此认定它是原入口。
- **独立命令**：把所需资源与 `.mjs` 按原布局复制到空目录，断网用 Node 试跑。缺少依赖时先修复构建，不要求用户安装作者环境。
