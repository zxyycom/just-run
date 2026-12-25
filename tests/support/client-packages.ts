// 消费方需要的原生包文件。独立插件和完整 JR 均按这份约定验收，不从待测的资源声明推导。
export const clientPackages = [
  { language: "python", manifest: "pyproject.toml", files: ["jr_client/__init__.py", "jr_client/py.typed"] },
  { language: "rust", manifest: "Cargo.toml", files: ["Cargo.lock", "src/lib.rs"] },
] as const;
