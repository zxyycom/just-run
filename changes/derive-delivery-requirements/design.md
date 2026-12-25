# Design

按内容判断安装包兼容性。

## Context

所有安装包都锁定制作机，纯脚本也要分平台交付。见[长期依据](../../docs/records/decisions/261225-derive-installation-targets-from-artifacts.md)。

## Goals / Non-Goals

同一份可移植制品能用于不同目标，已知冲突提前报告。只使用隔离环境验收。

## Decisions

### Intended Change

从运行依赖、作者声明和文件布局判定要求，保留 Node 下限。

### Resulting Impacts

统一归档、安装、受管目录启动和升级的判断，兼顾已有安装。

## Risks / Trade-offs

不明内容保守处理；不因现场另备工具阻止安装。

## Open Questions

无。

## Implementation Observations

- [安装契约](../../docs/installation/directory.md#目标平台与可移植性)和交付实现一同更新。归档和发行安装复用已读取的字节；受管验证只核对实际交付的运行包，不把锁里未安装的可选实现当作主机要求。
- Linux x64、Node.js 24.18.0：`node --test tests/distribution/delivery*.test.ts tests/installation/{delivery-archive,delivery-site,managed-delivery}.test.ts` 通过 56 项。覆盖通用与受限归档、旧格式、受管启动、升级冲突与回滚。运行包的 Node、系统和 CPU 限制不符时保留旧版；更换 Node 后可替换不再兼容的旧包。
- `bun run release` 生成的 JR 经 ZIP 发行源和单包安装，均得到 `platform: any`。只在 Linux 实机验证；同一原件的 Windows 运行结果待云端验收，原生模块和系统库仍需在实际目标环境核验。
