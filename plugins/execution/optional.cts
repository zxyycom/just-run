// 同步入口在选用能力时才解析实现。字面量 require 让随版单文件构建仍能收集对应源码。
export declare function schedulerModule(): typeof import("./scheduling/scheduler.ts");
exports.schedulerModule = () => require("./scheduling/scheduler.ts");
