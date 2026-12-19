# Proposal

本计划跟踪从调用到复看的交付条件。

## Why

大表外置会使绘图找不到列，缺图筛选会丢提醒，不同入口需要反复调整预算与复看范围。

## Outcome

在五个选装插件之间直接传递评选、拼版和声画测量结果，复用一套可复制的复看请求。

## Scope

### Intended Change

统一拼版参数源；保留原件提醒、字段与坐标；增加按比例拼版和限字节拆页、点注与新轮复评、图像筛查及运动补偿、补帧与声画候选定位、共享轴绘图。

### Resulting Impacts

插件清单、帮助和独立分发同步；可运行请求只引用公开动作。

## Success Criteria

五个插件回归覆盖典型、边界和失败行为，完成独立正确性和终验优化。通过公开动作验证大表绘图、缺图传递、示例与独立构建及决策一致性。

## Affected Owners

plugins/ 下的 image-kit、pick-board、plot-kit、video-kit、audio-kit，examples/、workflows/ 与 docs/records。
