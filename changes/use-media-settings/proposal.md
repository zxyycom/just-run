# Proposal

让媒体工具共用解释器，保留单个工具和业务请求的选择权。

## Why

五个工具各有解释器环境变量。只想换一套本机 Python 时需要逐项设置。

## Outcome

五个工具可使用同一解释器。专属覆盖、撤销和原环境变量仍可用；图片质量与评选端口保持私有。

## Scope

### Intended Change

Image Kit、Video Kit、Audio Kit、Plot Kit 和 Pick Board 接入统一解析。核对其他现有插件的配置性质。

### Resulting Impacts

保留 Python 单次执行、进程复用、输入路径和拼版预设行为。作者目录之外可运行插件包及独立命令。

## Success Criteria

同一环境两个以上插件实际复用、单独改值并撤销；调用目录不能指定 Python。拼版质量可覆盖且显式请求优先，评选端口只影响相应工具。

## Affected Owners

[媒体工具](../../plugins/README.md#可选项目)、[原生进程](../../docs/plugins/native-processes.md)、[插件包](../../docs/distribution/package.md)与集成测试。
