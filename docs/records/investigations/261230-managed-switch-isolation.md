# 全局切换：谁能在写入中途看见另一版

2026-12-30，Linux x86_64，Node.js v26.8.2。基线 `8bb439c` 的安装路径存在可重复的交错：
发行直链已运行第 2 版，[全局绑定](../../../plugins/sources/cache.ts)仍返回第 1 版。
仅锁部署或持久记录写入次序无法保护旧 JR、直连脚本和外部编辑器。
按[切换决策](../decisions/261230-switch-global-jr-by-affected-state.md)，这些访问不能隔离时，多项变更应在写入前停止。

## 如何复现原窗口

在独占临时根内另设用户目录、两套 `JR_HOME`、工作目录、缓存、存储和 PATH。
使用形如[安装夹具](../../../tests/installation/install.test.ts)的本地 `stamp` 发行清单，两个版本各有独立摘要和只输出版本号的 CLI。
没有启停服务或调用 pnpm。每条路径使用新 Home。

三组各自执行 `use <本地清单>`、`link stamp`、发布第 2 版、`update stamp`、`unlink stamp`、`link stamp`、`remove stamp`。

1. 从 [Install](../../../plugins/install/install.ts) 直接调用 `manageDependencies`，
   从 [Manager](../../../plugins/manager/index.ts) 以 `global: true` 调用动作，
   或设置 `JR_INVOKED_AS=global-jr` 后调用源码 CLI `node plugins/launcher/main.ts`。
2. 在写进程用临时 `node --import` 探针包装 `node:fs/promises`，同步内建模块导出。
   每次真实 `unlink` 撤链、链接文件句柄关闭、`rename` 替换声明或锁后，先暂停返回。
   此时记录声明和锁，另起进程读 `globalPins()`，链接存在就直接执行，结束才让写进程继续。
3. 另做一组，在撤链完成后插入另一个进程的 Manager `link`。
   父进程在各组期间持有临时工作区 `package.json` 锁和模拟配置的 `service.yaml.start` 锁。
   这些锁只能验证锁名不重叠，不能替代真实的 pnpm 或实例启动测试。

前三组的安装命令全部退出 0。下表中“无”是确实缺失或查询无匹配，不是读取报错。

| 暂停位置 | 声明含 stamp | 锁中版本 | globalPins | 直链输出 |
| --- | --- | --- | --- | --- |
| 首次 use 写声明后 | 是 | 无 | 无 | 无 |
| 首次 link 关闭文件后 | 是 | 1.0.0 | 1.0.0 | 1 |
| update 撤链后 | 是 | 1.0.0 | 1.0.0 | 无 |
| update 新链接关闭后 | 是 | 1.0.0 | 1.0.0 | 2 |
| update 换锁后 | 是 | 2.0.0 | 2.0.0 | 2 |
| remove 写声明后 | 否 | 2.0.0 | 无 | 无 |

第四组在 `unlink` 中途重新建立了链接，下一次显式 `link` 因 `EEXIST` 退出 1，证明插入的写入确实可见。
随后 `remove` 撤链时再插入 `link`，两个操作都退出 0。最终声明和锁都不再含该绑定，直接运行链接仍输出 2。

## 要覆盖哪些入口

- [changeLinks](../../../plugins/install/install.ts) 的撤销栈属于当前进程；
  [saveState](../../../plugins/install/state.ts) 比较原文后分次替换。
  保护应从实际全局目标判定后、读取原态前开始，覆盖链接操作和最后发布，CLI、动作和直接调用共用。
- [路径锁](../../../plugins/paths/file-lock.ts) 对同一规范名的参与者有效，退出即释放。
  部署侧先锁 `catalog.json`；[作用域互斥](../../../plugins/paths/transaction.ts)再依次锁 Home 的 `.jr-switch-pending`、
  [pnpm 工作区](../../../plugins/pnpm/pnpm.ts)的 `package.json` 和受影响实例的配置路径加 `.start`。
  同组规范化、去重、排序；冲突退出。已持同名锁时不能二次取锁。
- [全局查询](../../../plugins/manager/discovery.ts)、[命令选源](../../../plugins/manager/dispatch.ts)与
  [动作加载](../../../plugins/local/requests.ts)可能分开读清单和锁。
  在形成完整输入前后用[只读屏障](../../../plugins/paths/isolation.ts)检查标记和修订，变化即丢弃；
  分派后仍读全局绑定的宿主须在初始化业务模块前复核交接时的修订。检查不能延后到执行完业务。
- [实例启动](../../../plugins/service/client.ts)已持启动锁时，[解析全局宿主](../../../plugins/service/instances.ts)只复核读屏障，不能反向等待 Home。
  若来源可能变化，缺少逐实例授权、停写与兼容证据时整体阻断。旧直链可绕过所有 JR 读取函数，仍需另证隔离。

## 持久协调的实测范围

在仓库根运行 `node --test tests/installation/managed-transaction.test.ts`。
[用例](../../../tests/installation/managed-transaction.test.ts)独占临时根，以两个 Home、一个部署和合成文件验证
[协调层](../../../plugins/launcher/managed/transaction.ts)，不依赖当前默认版或全局命令树。

- 无隔离提供者、锁冲突、授权变化或同内容换文件时拒绝提交。跨提交读取或交接旧修订时拒绝消费。
  主动回退另作预检，恢复原文、模式和缺失项；成功后再编辑会阻断回退。
- 子进程在部署标记、声明、默认引用、部署修订和完成结果发布后退出 73。
  有完成结果的只核对收尾，其余逆序恢复；连续两次恢复不重写已还原的声明。
- 锁文件发布时单次抛错会立即复原；恢复时再次抛错会保留标记并可独立续查。
  另一用例在锁发布后退出，再用同内容新文件替换声明，恢复两次都保留外来文件和标记。
- 临时根内的隔离由测试方提供。仅验证 Linux 本地同设备上的文件和目录同步、改名及硬链接操作与进程退出。
  未模拟断电、网络文件系统、挂载别名、Windows、旧版进程、真实实例竞争或共享 pnpm 工作区改写。
  正常部署尚无能跨进程退出排除外来访问的隔离提供者；这些结果不足以开放换源、迁移或写入式恢复。
