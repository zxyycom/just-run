// 只读 schedule 字段无需内核。按需查环、编译资源时复用内核，不依赖队列实现。
export declare function relationModel(): typeof import("../../../vendor/scheduler-core/src/model.ts");
exports.relationModel = () => require("../../../vendor/scheduler-core/src/model.ts");

export declare function resourceModel(): typeof import("../../../vendor/scheduler-core/src/resources.ts");
exports.resourceModel = () => require("../../../vendor/scheduler-core/src/resources.ts");
