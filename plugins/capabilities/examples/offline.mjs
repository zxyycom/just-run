// 只有显式运行 JR 请求才会调用；不打开示例引用的文件。
export default function echo(input) {
  return { received: input };
}
