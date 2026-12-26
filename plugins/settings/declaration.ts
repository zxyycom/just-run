import { compileSettings } from "./contract.ts";

// 发现和构建只验证内联声明，不选择当前用户的配置目录。
export function validateSettingsDeclaration(declaration: unknown): void {
  compileSettings(declaration);
}
