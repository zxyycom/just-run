# 判断一个候选能否满足需求

Capabilities 的 `match({groups, match})` 只比较一个候选的生效声明和条件，不查项目或候选动作的 Schema。即使未命中也返回[判断和逐组依据](#匹配规则)。
要从本层和直接依赖中找工具，用 Manager 的 `global-jr search --in .`，默认只列命中项。

## 在请求中匹配

完整 JR 的 `plugins/capabilities/jr.yaml` 提供只读动作 `match`。在工作目录保存 `match.yaml`：

```yaml
run:
  $match:
    groups:
      large: {resolution: 4k, images: {max: 6}}
      small: {resolution: 2k, images: {max: 14}}
    match: [{images: 12}, {resolution: 4k}]
```

- **单独试跑**：从完整 JR 安装目录复制整个 `plugins/capabilities/` 到 `match.yaml` 旁，运行 `global-jr run --in ./capabilities match.yaml`。
- **绑定到项目**：在 `jr.yaml` 的 `plugins` 下加 `caps: ./capabilities/jr.yaml`，未复制时改用安装版清单的绝对路径。
  把 `$match` 改为 `$caps.match`，运行 `global-jr run match.yaml`。

首项的 `result.status` 是 `miss`：`large` 最多接 6 张，`small` 不支持 4K。把 12 改为 6 就会命中 `large`。

## 在 Node 中匹配

将同版源码包 `plugins/capabilities/` 和 `plugins/contracts/` 并排放置。随版动作目录不是 Node 包。
在 `capabilities/` 用 pnpm 11.9.0 和 Node.js 24.18+ 运行：

```sh
pnpm install --offline --prod --frozen-lockfile
node --input-type=module <<'JS'
import { match, capabilityMatcher } from "@just-run/capabilities";

const groups = { large: { images: { max: 6 } } };
console.log(match({ groups, match: { images: 6 } }).status); // match

const check = capabilityMatcher({ images: 7 });
console.log(check(groups).status, check({}).status); // miss unknown
JS
```

从相邻的 `app/` 导入时，在其 `package.json` 的 `dependencies` 中加 `"@just-run/capabilities": "link:../capabilities"`。
在 `app/` 安装依赖后即可用同一条 `import`。

多个候选共用条件时，`capabilityMatcher(match)` 只整理一次条件。逐个调用 `check(groups, path?)` 得到与 `match` 相同的结果。可用 `path` 指定声明出错时的路径前缀（默认 `/groups`）。

## 匹配规则

动作和 Node 函数 `match` 只接受以下两个字段，都须显式传入，均可写 `{}`：

- `groups`：组名 → 字段声明对象。每组是一种用法，不能跨组拼条件。
- `match`：条件对象或对象数组。数组累加条件，同名字段也逐项判断，顺序不影响结果。

条件值是字符串、有限数字、布尔值或 `null`。声明的标量须同类型、同值才匹配。缺字段不同于声明 `null`。
声明也可用 `{max: 6}` 表示不大于 6 的数字，字符串 `"6"` 不符合。`max` 须为有限数字。组名和字段名不能为空或纯空白。格式错误会报错，不算未知。

返回 `{status, groups}`。输出的 `groups` 是数组，每项含 `name`、`status` 和 `conditions`。
每个条件给出 `field`、`requested`、`status`，有声明时另有 `declared`。

- **组内**：有冲突即 `miss`；无冲突但缺字段为 `unknown`；全部满足为 `match`。
- **候选**：有一组命中即 `match`，否则有未知组为 `unknown`，所有组都冲突才是 `miss`。没有条件总是 `match`；有条件但没有组时为 `unknown`。
