# 受管启动器升级对照：安装位置与状态目录

[首装与选版调查](../../261230-try-managed-jr.md)的补充实验。2026-12-30，Linux x86_64，Node.js 26.8.2，Bun 1.4.4，pnpm 11.9.0。两组都在独立临时目录离线进行。

## 控制变量

`bun run build:managed` 生成私有部署，缺少版本号，直接 `pnpm pack` 报 `ERR_PNPM_PACKAGE_VERSION_NOT_FOUND`。
仅在两份临时副本中分别填入 0.0.1 和 0.0.2 后制包。两版启动器代码相同。

用 `bun run build:node <目标目录> 0.3.0` 和 `pnpm pack` 制作普通宿主包。
两组均用 pnpm 隔离布局安装启动器，执行 `jr-admin prepare`、预览并确认 `add --initial`。升级前各有一个健康宿主，`global-jr check` 均通过。

## 结果

| 启动器从 0.0.1 更新到 0.0.2 | 升级后的 `jr-admin status` | 升级后的 `global-jr check` |
| --- | --- | --- |
| 直接调用 `node_modules/.bin` | 部署根随包版本变化，0 个宿主 | 失败，尚未指定默认安装 |
| 三个入口留在固定部署根，`plugins` 链接到包内实现 | 与升级前完全一致，1 个健康宿主 | 通过，仍为 0.3.0 |

两组原目录的 `catalog.json` 和 `default.json` 内容均未变化。[入口](../../../../../plugins/launcher/managed/entry.ts)把 `bin` 的父目录传给[状态读写逻辑](../../../../../plugins/launcher/managed/store.ts)。第一组更新后读的是另一个目录。切换工作目录或 `JR_HOME` 都无法改变这个位置。

两版仅版本号不同，验证的是安装位置变化。符号链接用于固定实验中的入口位置。实验未覆盖真实跨版本兼容、联网首装或 Windows。
