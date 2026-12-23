# 两版 Cordis 核心与 JR 的协作实验

[首轮报告](../../261223-evaluate-cordis-for-jr.md)的复核材料。2026-12-23，Linux x86-64、Node.js 26.8.2、pnpm 12.4.2、Bun 1.4.4。下面的脚本只复现缺依赖时的等待结果和两次重接，隔离范围与打包体积来自另外两组实验。

## 重接与退订

在独立空目录中安装两版核心。把下方 JavaScript 保存为 `probe.mjs`，在同一目录运行。

```sh
pnpm --ignore-workspace add --ignore-scripts --save-exact @deepseek-ai/cordis@4.2.1 cordis@4.0.0-rc.16
node probe.mjs
```

两版共用 `plugin` 入口，便于对照；[上游 rc.16](https://github.com/cordiverse/cordis/blob/9aba57ae1d6d648926535838a08f19ab2a0e3cd7/packages/core/src/component.ts#L387-L407) 已推荐 `use`。消费者先于服务挂载，每次挂上和撤下服务后各发一次 `tick`。

```js
for (const pkg of ["@deepseek-ai/cordis", "cordis"]) {
  const { Context } = await import(pkg);
  const root = new Context(), log = [];
  const view = root.plugin({
    inject: ["feed"],
    apply(c) {
      const id = c.feed.id;
      c.on("tick", () => { log.push(id); });
      c.effect(() => () => { log.push("停" + id); });
    },
  });
  try { await view; console.log(pkg, "等待返回", view.state); }
  catch (e) { console.log(pkg, "等待拒绝", e.code); }
  for (const id of ["A", "B"]) {
    const source = root.plugin(c => { c.provide("feed", { id }); });
    await source;
    await view;
    root.emit("tick");
    await source.dispose();
    root.emit("tick");
  }
  await view.dispose();
  console.log(log);
}
```

DSH 版输出 `等待返回 0`（该版枚举的 `PENDING`），上游输出 `等待拒绝 PENDING`。随后两版的事件和清理顺序均为 `A → 停A → B → 停B`。

## 更换提供方影响多少消费者

在 DSH 版核心中用 `isolate("feed")` 分左右两组。只更换一次左侧提供方，右侧消费者始终只启动一次。

| 左侧直接消费者数 | 左侧额外启动次数 |
| ---: | ---: |
| 1 | 1 |
| 8 | 8 |
| 64 | 64 |

[通知代码](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/vendor/cordis/src/reflect.ts#L362-L386)仍遍历注册实例，再按依赖名和作用域筛选。表中统计的是重新启动次数，不是遍历次数。隔离作用于服务选择，不提供代码沙箱。

## 单文件打包样本

对同一 `count("hello")` 动作，分别直接调用 JR，或经一个服务和一个消费者转调。各用 `bun build <入口> --target=node --format=esm --minify` 打包，Node 执行三个产物均得到 `5`。

| 入口 | 字节数 | 相对直接调用增加的字节数 |
| --- | ---: | ---: |
| 直接调用 JR | 236,820 | 0 |
| DSH 核心 4.2.1 转调 | 268,276 | 31,456 |
| 上游核心 4.0.0-rc.16 转调 | 274,263 | 37,443 |

差值包含转调代码，不含 Loader、HMR 或完整 DSH。样本只说明该打包条件下的体积，不能外推到正式制品或运行性能。

## JR 对照工作流

在 JR `db4e855`、调度内核 `83bd051` 上，以独立的 `JR_HOME` 和合成输入运行。以下路径相对 JR 仓库根目录。

| 命令 | 首轮观察 |
| --- | --- |
| `node workflows/targeted-loading.ts` | 16 项通过 |
| `node workflows/lifecycle.ts` | 13 项通过 |
| `node workflows/instance-usage.ts` | 9 项通过 |
| `node workflows/host-bindings.ts` | 在隔离宿主换版、移除再补回原件后，按原提交续查 |
