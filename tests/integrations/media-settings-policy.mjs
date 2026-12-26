// 复制到隔离的全局项目。计数随本进程中这份策略的执行递增。
let next = 60;

export function constant(value) {
  return value;
}

export function quality() {
  return { quality: ++next };
}

export function both({ identify }) {
  const values = quality();
  const python = process.platform === "win32" ? "python" : "python3";
  return { ...values, python: identify ? "/python/" + values.quality : python };
}
