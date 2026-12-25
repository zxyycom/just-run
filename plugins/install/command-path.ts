import { delimiter, relative } from "node:path";

// 持久配置不会改变已经启动的终端。
export function inCurrentPath(bin: string) {
  return process.env.PATH?.split(delimiter).some(item => item && relative(item, bin) === "") ?? false;
}
