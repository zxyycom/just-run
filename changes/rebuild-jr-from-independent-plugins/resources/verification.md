# 用普通插件组合 JR：总验收

Linux x64（WSL2），Node 26.8.2、Bun 1.4.4、pnpm 11.9.0。实现修订 `0d7ec0c`，重排对照 `383c7aa`，内核 `6f8563c`。临时 HOME、JR_HOME、缓存副本和回环端口，不依赖现有 JR 安装。

## 四类检查

- **自描述**：逐个读取 57 份清单，按种类列举、按名查到 124 个动作和 36 个命令。另跑下列两次 capabilities，覆盖示例形状、计数、回调和包。
- **静态依赖**：19 条目录外引用、14 条待核实记录，无直接漏声明报告。新增的动态加载点是应用启动脚本，改用独立安装专项核对。
- **隔离消费**：185 条插件依赖链接未指回作者仓库，未复制根依赖。105 个 Node 键中，101 个可直接加载，3 个在插件包生成后消费，1 个是应用启动脚本。入口的最小前提和失败对照见[调查报告](../../../docs/records/investigations/261226-verify-plugin-independence.md)。
- **交付**：从默认开发环境完成两轮构建，再恢复三个独立扩展。首装、升级、恢复与跨语言替代验证见下列完成态和第二轮专项。未将单文件自举等同于脱离项目源码自建。

## 阶段恢复点

| 完成态 | 复核内容 |
| --- | --- |
| `e1dba6a` · separate-declaration-discovery | 七包副本、显式公开、按直接别名查调、三级作用域 |
| `7234159` · compose-plugin-entrypoints | 独立五包笔记命令、直接回调、批次与设置、附件、缺内核 |
| `98e9452` · verify-source-delivery | 整包与选库、声明冲突、源码测量、按源锁定、离线应用、受管升级与失败保留 |

例如 `git show 98e9452:changes/verify-source-delivery/resources/verification.md` 可取回当时的命令、结果和限制。

## 默认组合

```bash
bun run setup:dev
bun run just-run check
bun run build "$first"
JR_INVOKED_AS=global-jr node "$first/just-run.min.mjs" build "$second"
cli="$second/just-run.min.mjs"
JR_INVOKED_AS=global-jr node "$cli" publish "$second" "$feed"
bun run setup:plugin extensions/magpie extensions/mihomo extensions/system-one
bun run gate --all --plugin extensions/magpie --plugin extensions/mihomo --plugin extensions/system-one
node tests/projects/capabilities.integration.ts --plugin extensions/magpie --plugin extensions/mihomo --plugin extensions/system-one
node tests/projects/capabilities.integration.ts count transform package
node tests/distribution/build.integration.ts
node tests/distribution/root-manifest.integration.ts
```

`$first`、`$second` 和 `$feed` 分别指向三个新的仓库外目录。默认自举时没有准备 Magpie。两轮都通过 `check`；单文件和 131 项资源逐字节相同，构建记录仅 892 项输入的排列不同。
每轮在笔记副本构建，单独移出命令验证帮助、计数 5、格式化 NOTES 和缺参退出 2。第二轮本地发行返回 just-run、0.3.0 和清单位置。

完整门禁在独立检出和原工作区各通过 14/14 项，无失败、跳过或不可用项。

- 根作者命令不再重复转发 build、publish。默认 build 在原结果上多返回 target、path；自定义请求仍优先。正式 release 保留版本、构建、发行、单包与两步摘要回调。
- 重排对照使四个入口的旧路径不可用，并改绑 CLI 动作。根脚本仍构建 JR，全局入口构建调用方。源码、单文件与搬移后的随版工具都能构建传递参数的命令树。七组写死原路径的反例均被检出。
- 重复准备 System One 成功。在测试副本的开发制品中加入未受管文件后再次准备会拒绝替换，原内容不变。641 条开发链接均在新检出内。

## 第二轮专项

在独立检出传入完整第二轮目录或其中的 CLI。构建与重排专项、示例扫描、项目外调用和 Runtime 单独消费在原区以同一实现复核，使用隔离的测试目录。

```bash
for case in service/{entrypoints,entrypoints-service,service} hosting/{idle,instances} distribution/attachment-delivery; do
  node "tests/$case.integration.ts" "$cli" || break
done
for case in service/events distribution/{delivery,service-delivery,node-library,bootstrap,tool-actions,project-delivery} installation/management-author; do
  node "tests/$case.integration.ts" "$second" || break
done
node tests/distribution/release.integration.ts
node tests/distribution/artifact-build.integration.ts
node plugins/extensions/mihomo/test/mihomo.integration.ts
node plugins/extensions/system-one/test/consumer.integration.ts "$second"
bun run release --check-version
bun run release "$candidate"
(cd "$candidate" && sha256sum --check --strict SHA256SUMS.txt)
```

上述专项均通过。回环服务从 A 切换到 B 后，另一项目仍查到 A 的原单；中断后只接续旧任务，附件摘要和字节一致。检查点故障保留实例，显式恢复后再释放。
应用离线接收端在移开来源后可用。候选在新的临时目录生成，ZIP 与单包均可安装，三项摘要匹配。没有发布、切换真实服务、覆盖安装或更新内核。

Windows、真实网关和存储、外部 mdpeek、完整媒体工具链及 Python wheel 安装未验收。具体替身和适用条件见[验证范围](../../../docs/records/investigations/261226-verify-plugin-independence.md#验证范围)。
