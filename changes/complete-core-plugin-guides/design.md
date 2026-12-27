# Design

先从源码项目确定检查范围，再分别检查项目摘要、阅读入口和实际调用。

## Context

在 `14ec4f1`，按受版本控制的 `jr.yaml` 或 `package.json` 所在目录去重，排除扩展、示例、测试、夹具和测量目录，得到 28 个主线项目。
全部已有 README。[Schema](../../plugins/schema/README.md) 和 [Remote](../../plugins/service/remote/README.md) 只有包清单。

对其余 26 个项目逐个调用 `@just-run/declarations` 的 `describe({file})`，均返回名称、描述和可用的阅读入口。其中 13 个的 `entries` 为空，说明项目可查和动作可调用是两件事。

## Goals / Non-Goals

说明完整度以读者能否选用为准。短说明可以满足单函数插件；内部文件由所属插件说明。保持扩展、第三方库和用户项目各自的声明自由。

## Decisions

### Intended Change

1. 按上述两种清单交叉盘点，包含嵌套的 `service/remote` 和没有 Node 包的客户端。数量只是本次基线。`scripts/dev-plugins.json` 选择开发依赖，不能代表核心插件范围。
2. 用 `name`、`description` 表达身份和用途。README 指向真实模块、动作或命令，说明最小依赖、示例与结果。已有合格内容沿用。
3. 在[维护说明](../../docs/development/documentation.md)写清复核方式。复用现有声明扫描或文档审阅检查可机械判定的缺项，人工核对示例和摘要含义。

### Resulting Impacts

- [Declarations](../../plugins/declarations/README.md#阅读入口) 可按清单找到说明；验证 `describe` 的 `name`、`description`、`documentation` 和 `entries`。保留普通 Node 包的 README 回退。
- 新清单会参与最近项目选择。在两处目录分别检查 `jr` 与 `global-jr` 的环境，修正受影响的维护调用，不改变[选择规则](../../docs/architecture/assembly.md#区分两个启动入口)。
- 只交付模块时核对[选包方式](../../plugins/build/docs/package.md)，按真实的既有交付目标复验，不因增加项目说明就交付新动作。

## Risks / Trade-offs

只扫描已有 `jr.yaml` 会漏掉缺清单的项目。仅检查 README 存在也会放过错误入口。把小插件、嵌套库和已公开动作的插件放在一起对照。

## Open Questions

无。

## 验收记录

Linux x86_64，Node 24.18.0、26.8.2，Bun 1.4.4。核对主线源码和本地临时构建，未安装到实际环境。

- `bun run docs` 发现 28 个核心项目，缺项为零。两种清单并存的有 26 个。用 `describe`、`global-jr inspect --in .` 和 `show --in .` 逐项核对，
  15 个无 JR 入口；54 个动作、27 个命令、128 个 Node 导出映射与原版一致。全仓 `node tests/projects/capabilities.integration.ts` 通过，56 个项目、141 个公开入口。
- `node --test tests/projects/documentation.test.ts` 6 项通过。临时项目覆盖缺清单、无名称、空描述、缺 README 和合法空导出；扩展不受此规则约束。
- Schema 和 Remote 源码目录的 `jr` 分别从根和 Service 切到本项目，全局自检不变。Node 示例能拒绝错误类型和非法提交号，随版 Time 的首个时刻为 6000，停检返回 null。
  `bun run pack:runtime` 改前改后解包内容一致。两库仍无精确版本，直接制包均被拒绝。未实际安装本地别名。
- `bun run gate --scope projects` 8 项通过，4 项未选。细化审阅提示后复跑文档测试、`bun run docs` 和 `bun run check` 通过。
  `261227-describe-every-core-plugin` 已对齐，`bun run decision check` 通过。
