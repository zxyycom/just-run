function missingModule(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "ERR_MODULE_NOT_FOUND";
}

// 独立命令内联了依赖。仅导入失败时复核入口，不能把包内文件或传递依赖损坏当作没装。
export async function optionalMagpie() {
  try {
    return await import("@just-run/magpie/native");
  } catch (error) {
    if (!missingModule(error)) throw error;
    try {
      import.meta.resolve("@just-run/magpie/native");
    } catch (resolution) {
      if (missingModule(resolution)) return;
    }
    throw error;
  }
}

export async function loadMagpie(operation: string) {
  const magpie = await optionalMagpie();
  if (!magpie) throw new Error("System One：" + operation + " 需要可选依赖 @just-run/magpie，请先安装");
  return magpie;
}
