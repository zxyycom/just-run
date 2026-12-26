// 同步订阅只需普通事件流。单独收集这个入口，不把触发规则和计时器打入数据包。
export declare const createEventStream: typeof import("@just-run/events").createEventStream;
exports.createEventStream = () => require("@just-run/events").createEventStream();
