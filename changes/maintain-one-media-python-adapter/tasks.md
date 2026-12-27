# Tasks

按[推进顺序](../../docs/records/issue-drafts/261227-review-plugin-responsibilities.md#推进顺序)在核心插件说明补齐后并行推进，先留基线，再同步并复验交付。

## Readiness

- [ ] 0.1 核对五份文件、导入、`files` 和资源，确认副本无独立改动。备好媒体工具、离线缓存和[同版 Settings](../../tests/integrations/settings-package.test.ts)。
- [ ] 0.2 在[隔离目录](../../docs/testing/strategy.md#隔离与证据)按 2.2、2.3 留下改前结果。失败时先区分缺依赖和原有制品问题。

## Implementation

- [ ] 1.1 按设计增加 `bun run sync:media-python`，保留副本来源标记、本地导入和现有交付路径。
- [ ] 1.2 复用一致性断言，补同步行为测试。测试与测量发现漂移时提示目标和修复命令；仅改同步脚本也应选中 `integrations`。
- [ ] 1.3 更新[维护说明](../../plugins/native-process/docs/python.md#维护单次入口)，区分作者同步和用户调用。
  按[核心插件说明约定](../../docs/records/decisions/261227-describe-every-core-plugin.md)核对 Native Process 清单和 README 示例。
  勾选前按[项目知识维护](../../docs/records/README.md#交付前反查)交接单源维护、保留副本的理由。

## Verification

- [ ] 2.1 在临时副本只给源追加注释，同步后比对四份字节。重跑零写入。再做两次反例：
  - 只改 Plot 副本，运行 `node --test tests/integrations/media-settings.test.ts`，应点名失败且不回写；同步后通过。
  - 一份过期、另一份缺失或换成链接，同步应报出异常路径且未写任何目标。
- [ ] 2.2 仓库外一次只放一个 Kit 和声明的依赖，核对链接不回指仓库。不预跑同步，按[合成样本](../../plugins/native-process/benchmarks/native-media.ts)试跑命令：
  - `audio tracks` 读到 8000 Hz；`image measure` 在 `[0,0]` 取到红点。
  - `video frames` 第 0 帧为 0 秒；`plot render` 保存 PNG。
  - 各命令把对应的 `*_KIT_PYTHON` 指向不存在的路径，用 `-` 输入两行同名 `file` 键。应报键不唯一，而非缺解释器或模块。
- [ ] 2.3 每个 Kit 分别用 `global-jr pack <新文件.tgz>` 和 `global-jr build <新目录>` 交付，移开临时作者目录后两路复跑 2.2。
  - 离线安装，在原消费项目改挂插件包，核对包内适配器、动作及依赖实际路径。
  - 独立命令连同资源移到无 `node_modules` 的空目录，用 Node 运行。
- [ ] 2.4 验证只改同步脚本时的自动选测。运行 `bun run gate --scope integrations`，核对设置、单次与复用、stdin。若涉及主线构建或资源准备，在该版本复验受影响的交付路径。
  按 Kit 和交付方式记录命令、平台、结果与未验项。
