# 更新 Test Design

使用本 Skill 的指令无需安装依赖。在 [Test Design](../SKILL.md) 目录运行 `node scripts/update-skill.ts` 前，核对随包 `package.json` 要求的 Node 版本和依赖。更新会覆盖正式包中的同路径文件，先确认如何保留本地定制。

已有兼容宿主依赖即可复用；普通运行、导入与检查不自动安装。依赖不可用时，使用随包 manifest 固定的 pnpm 显式执行：

```bash
pnpm --dir "<skill-directory>" install --ignore-workspace --prod --frozen-lockfile --config.node-linker=isolated
```

运行时文件或 manifest/锁文件损坏时，重新获取完整 skill 后再安装并重试。源码更新成功不证明依赖兼容；需要时按新包锁文件显式安装。
