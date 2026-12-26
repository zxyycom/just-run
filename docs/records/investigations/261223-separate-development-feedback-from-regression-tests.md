---
title: "我怎样改进模型写的测试：从测试账本、Test Design 到 JR 工作流"
id: "261223-separate-development-feedback-from-regression-tests"
formedAt: "2026-12-23T02:25:44Z"
question: "我为什么从改进测试设计走到复用开发工作流？怎样让模型在开发时充分验证，又能判断哪些检查值得长期保留？"
tags:
  - "development"
  - "just-run"
  - "regression-testing"
  - "test-design"
  - "test-evidence"
  - "workflows"
relations: []
---

## 形成时背景

有一段时间，我一边让模型给新功能写测试，一边又在教它怎么把刚写出来的测试删掉。

知道程序内部怎么运转，能构造平时难碰到的状态；站在使用者一边，又能撇开实现判断结果。可模型刚按自己的理解写完实现，接着就按同一个理解挑输入、写预期。一旦理解错了需求，测试照样能通过，日后纠正行为反而会触发一批失败。

可有些测试也给了模型一个把程序跑起来、看看实际效果的机会。**我想让模型在开发时多试几次，又想把值得长期保留的检查挑出来。**

从我在 [vibe-check](https://github.com/zxyycom/vibe-check) 做的用例账本，到我在 [skills](https://github.com/zxyycom/skills) 里反复改的 Test Design，再到 Just Run（JR）的开发工作流，都是为了解决这个问题。

## 调查目的

回看每次调整解决了什么，为什么还要再改。尤其是，既然已经有了挑选长期测试的方法，为什么我还需要开发工作流？

## 调查范围与依据

这篇回顾按 2026 年 7 月至 12 月的提交和设计记录展开。清理数量来自当时的验收记录；目录检查和深链测试对照历史源码，未重跑当时的门禁。本轮实际做了两组对照：改变账本搜索词和标签条件，调整 JR 三镜头请求的默认时长。

这些案例能解释我为什么改变做法，不能用来估计问题的普遍程度或 Test Design 的平均效果。具体输入、结果和源码见[随附资源](#随附资源)。JR 当前的验证方法见[测试策略](../../testing/strategy.md)。

## 调查结果与边界

### 7 月至 9 月：用账本找回每条测试的目的

看到一组相似的用例，我很难判断它们是在防不同的错误，还是把同一个非法输入换了几种写法。要删掉一个，又怕它恰好是唯一能发现某个问题的测试。

我先在 vibe-check 做了[用例编号账本](https://github.com/zxyycom/vibe-check/blob/8cdd3b5f9e47edec5d614e5d68525a0eed838efb/docs/testing/cases.md#L30-L37)。例如，当时有一条命令行用例要求：文件过大导致检查失败时，命令要以退出码 1 结束，使用者仍要拿到可解析的 JSON 报告。这样后来的人就知道，只看退出码会漏掉什么。

接着，我在 skills 里整理出 [Test Evidence Review 的早期规则](https://github.com/zxyycom/skills/blob/c28132a06c180af97afd8d161c53aab7eae824cc/docs/decisions/archive/260719-separate-test-value-from-ledger-validation.md)，用源码标记查漏，试过[按 Git 变更提醒复核](https://github.com/zxyycom/skills/blob/c28132a06c180af97afd8d161c53aab7eae824cc/docs/decisions/archive/260720-map-test-entries-and-trigger-scoped-reviews.md)。按文件登记，一个标记可能遮住同文件里的其他测试；细到每条测试一份记录，又常常只是把测试名抄了一遍。

回到 vibe-check，我把账本改成[按验证目的组织](https://github.com/zxyycom/vibe-check/commit/08e819edf3ef0f8422ee4f1addb512693055cb84)。一条记录（Case）说明想证明什么，可以关联几个可单独运行的测试；同一个测试也能为几个目的提供证据。后来我又把[登记检查和测试执行分开](https://github.com/zxyycom/vibe-check/blob/f43226c29838141e687167babde0eeac4de38f05/docs/decisions/separate-test-evidence-closure-from-execution.md)，并在 skills 里让[工具采集测试清单，维护者记录验证目的](https://github.com/zxyycom/skills/commit/a627b2704dc7dbf516954b2a1992ea0ce9e2517e)。

这样，翻账本能找到谁在检查某个行为，看执行结果能知道它有没有通过。还差一个问题：假如程序真的做错了这件事，测试会发现吗？

复查一次带标签的搜索，我才看清这两者的差别。测试要求只返回 `beta`，可原来的搜索词本身就只命中 `beta`，忽略标签也能通过。换成只命中 `alpha` 的词，再按 `beta` 过滤，正确结果是空集。漏掉任何一个条件都会多出一条记录。账本能找回测试的目的，能否发现错误还得看输入。

### 10 月：清理旧测试，也重新考虑要自动检查什么

在 skills 的[一次集中清理](https://github.com/zxyycom/skills/blob/58d5d1641dc3f56cb717057b9138fd7bc2c4bf96/changes/prune-low-value-tests/tasks.md#L5-L15)中，我从 1,443 个已登记的测试入口中删去 122 个，调整 43 项，其中两个入口合并，最后留下 1,320 个。账本帮我找到了要看的测试，取舍仍得回到每条测试实际能发现的错误上。

最让我犹豫的是那些“某件事绝不能发生”的断言。有些防的是用户仍会遇到的损失，有些记住的只是某次重构以前的写法。后者有时要靠测试自己重造旧的内部状态，才能继续运行。

同月，我在 vibe-check [调整了仓库结构检查](https://github.com/zxyycom/vibe-check/blob/f998ed4c4647194bbd602c8fc57b1a27130ee427/docs/investigations/measure-gate-test-boundary-simplification.md#L41-L45)。旧目录能否重新出现、哪些位置允许放 `index.ts`，改由文档和评审把关。产品代码依赖仓库脚本的错误，仍由程序拦截。大部分反例改用内存中的源码做语法分析，只留少量文件系统用例验证实际调用路径。

前者是把判断交给人，后者是用更便宜的方式检查同一个错误。等到集中清理时，编写、运行和评审的成本已经付过了。

### 10 月至 11 月：用 Test Design 把判断提前到动手之前

我在 skills 里[把测试设计从账本审查中拆出来](https://github.com/zxyycom/skills/blob/c28132a06c180af97afd8d161c53aab7eae824cc/docs/decisions/separate-test-design-from-evidence-catalog.md)。还没写测试，就能先问：谁依赖这个行为？什么输入能让正确和错误的实现给出不同结果？在哪一层能以最小代价看出差异？

起初，我想[先选值得自动保护的目标](https://github.com/zxyycom/skills/blob/c28132a06c180af97afd8d161c53aab7eae824cc/docs/decisions/archive/261104-select-test-automation-before-implementation.md)，再设计测试。可一旦认定“恢复很重要”，就容易把接下来的任务理解成“无论如何得留下一套恢复测试”。后来我改成[直接审查具体用例，新旧测试用同一把尺子](https://github.com/zxyycom/skills/blob/c28132a06c180af97afd8d161c53aab7eae824cc/docs/decisions/261105-admit-test-candidates-by-proof.md)：它能抓住什么错误？比已有检查多保护了什么？为什么值得付出这份成本？

例如，一万层的版本链可以暴露栈溢出，但用它检查查询限制时，如果两种限制各自都让查询返回两个节点，就看不出究竟哪一种生效。换成三个节点、每次只放宽一个条件，反而能分清。

Test Design 能帮我挑选长期测试。可模型刚写完一段代码，眼下想知道的往往只是“这几行跑出来是什么样”。为了回答这个问题，值得投入多少准备工作，又有多少应该留给下一次？

### 12 月：在 JR 里留下能反复运行的场景

有时，删掉一份测试，也就删掉了进入某个状态最方便的办法。下次改同一段代码，模型又得准备输入、加载插件、模拟中断。我想把这些准备留下，让它换个输入就能试。这就是我在 JR 里写开发工作流的初衷。这里的工作流指 `workflows/` 下的验证脚本。

拿[三镜头离线示例](../../../examples/README.md#运行三镜头示例)来说，把默认时长从 5 秒改成 6 秒，前两个镜头跟着变，第三个仍是 10 秒。这次换个输入就看到了效果。要判断恢复时有没有重复上传，光看返回的链接就不够了。[第一版工作流](https://github.com/zxyycom/just-run/blob/da37656f1fb5dccff46493d5812d1d9d1cbc3dbf/workflows/local.ts#L54-L69)保存了恢复前的调用计数，恢复原批次后再核对计数是否变化。这个观察能区分复用原结果和重新执行。

从第一版起，同一个脚本就在做两件事：帮我构造场景，替我判断对错。[后来这份脚本](https://github.com/zxyycom/just-run/blob/db4e855a8999bab5c697f3f16f8ec012df57e725/workflows/local.ts#L60-L95)又多了模板合并、循环引用和只读限制等检查。我在账本阶段遇到的问题回来了：这份脚本明天还用得上，是不是里面的每条断言都值得一直维护？

### 回看这几轮尝试

**运行场景值得复用，不等于其中每条断言都值得保留。** 我想先分开看两个问题。

- **下一次试验还得重复什么？** 能直接换输入，就用现有入口。难的是让宿主恰好在保存进度后中断，就考虑留下构造现场的方法。若成本在执行本身，缩小范围后仍要能看到目标错误。
- **以后还要拦住什么错误？** 重复提交可能让使用者多付钱，值得核对实际外发次数。重构后若旧入口已经消失，存档和其他调用方也带不进那个状态，就可以重审只针对这条路径的断言。外部仍可传入非法请求、只是被校验挡住，则说明防线还在起作用。

当时我打算从[请求展开](../../../plugins/dsl/docs/requests.md#同一动作的多组输入)和[托管恢复](../../testing/scheduling.md#验证保存和恢复)入手。下次再改同一处时，看是否又要重搭环境、是否漏掉同一类错误、行为没变的重构又要改多少断言。这些是检验设想的办法，不是这轮调查已经证明的收益。

## 随附资源

- [搜索条件、深链限制与三镜头请求的对照](./_resources/261223-separate-development-feedback-from-regression-tests/checks.md)
