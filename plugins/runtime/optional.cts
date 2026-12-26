// 随版入口的订阅和计时都是同步创建，只装配本地动作时不解析它们。
export declare function events(): typeof import("@just-run/events/triggers");
exports.events = () => require("@just-run/events/triggers");

export declare function time(): typeof import("@just-run/time/triggers");
exports.time = () => require("@just-run/time/triggers");
