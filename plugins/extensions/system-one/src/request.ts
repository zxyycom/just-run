import { Ajv, type ErrorObject } from "ajv";
import preview from "../resources/schemas/match-preview.schema.json" with { type: "json" };
import execution from "../resources/schemas/request.schema.json" with { type: "json" };
import type { PlanningRequest, Request } from "./questions.ts";

const ajv = new Ajv({ strict: true, ownProperties: true });
export const [checkSchema] = execution.allOf;
const validate = ajv.compile<Request>(checkSchema);

// 匹配只消费单次材料和题目；原路线用于标记，筛选约束单独给出。
type MatchInput = Pick<PlanningRequest, "input" | "questions"> & Partial<PlanningRequest> & {
  filter?: { format?: Request["format"]; context?: number; native?: boolean };
};
// JR 的 Schema 引用以各自文档为根。预览负责外层，执行时复用请求的完整材料和题型定义。
const { input, questions, model, account, provider } = checkSchema.properties;
const fields = preview.properties;
export const matchSchema = {
  ...preview,
  title: "System One 整份请求匹配",
  description: "按材料和全部题目查本地路线，不读取附件或查询账户。",
  definitions: checkSchema.definitions,
  properties: {
    ...fields, input, questions,
    model: { ...model, description: fields.model.description },
    account: { ...account, description: fields.account.description },
    provider: { ...provider, description: fields.provider.description },
  },
};

export function readMatch(data: unknown) {
  if (!ajv.validate<MatchInput>(matchSchema, data)) throw new Error("System One：" + invalid(data, ajv.errors ?? []));
  return data;
}

// 只把已知的路线能力限制降为不匹配；损坏的请求或实现异常必须向上传递。
export class RouteMismatch extends Error {}

const variants = checkSchema.properties.questions.additionalProperties.oneOf;
const kinds = ["boolean", "choice", "score", "locate", "extract", "forecast", "estimate"] as const;

export function kindOf(question: object) {
  return kinds.find(kind => Object.hasOwn(question, kind));
}

function decodePath(pointer: string) {
  return pointer.split("/").slice(1).map(key => key.replaceAll("~1", "/").replaceAll("~0", "~"));
}

function reason({ keyword, params, message }: ErrorObject) {
  switch (keyword) {
    case "minProperties": return "至少需要 " + params.limit + " 个选项或字段";
    case "required": return "缺少 " + params.missingProperty;
    case "additionalProperties": return "包含未声明的字段，请核对输入 Schema";
    case "uniqueItems": return "不允许重复项";
    case "enum": return "可选值：" + params.allowedValues.join("、");
    case "not": return "请检查互斥字段";
    default: return message ?? "字段格式无效";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// oneOf 同时报告其他题型的错误，只呈现当前题干对应的分支。
function questionError(question: Record<string, unknown>, errors: ErrorObject[]) {
  const present = kinds.filter(kind => Object.hasOwn(question, kind));
  if (present.length !== 1) return;
  const [kind] = present;
  const timed = "ranges" in question || question.media === "audio" || question.media === "video";
  const index = variants.findIndex(({ properties }) =>
    Object.hasOwn(properties, kind) && (kind !== "locate" || Object.hasOwn(properties, "ranges") === timed)
  );
  const prefix = "#/properties/questions/additionalProperties/oneOf/" + index + "/";
  return errors.find(error => error.keyword !== "oneOf" && error.schemaPath.startsWith(prefix))
    ?? errors.find(error => error.keyword !== "oneOf" && decodePath(error.instancePath).length > 2)
    ?? errors[0];
}

function invalid(data: unknown, errors: ErrorObject[]) {
  let error = errors[0];
  if (!error) return "输入不符合请求契约";
  const [field, id] = decodePath(error.instancePath);
  if (field === "attemptId") return "attemptId：请为每次发送生成新的小写 UUID v4";
  if (field === "input") {
    const digest = errors.find(item => /^\/input\/\d+\/sha256$/.test(item.instancePath));
    if (digest) return decodePath(digest.instancePath).join(".") + "：需要 64 位十六进制 SHA-256";
    return "input：需要非空白文字，或由文字与显式附件组成的数组";
  }
  if (field === "questions" && id && isRecord(data) && isRecord(data.questions)) {
    const question = data.questions[id];
    if (isRecord(question)) {
      const selected = questionError(question, errors);
      if (!selected) return "questions." + id + "：请指定且仅指定一个题型";
      error = selected;
    }
  }
  const path = decodePath(error.instancePath).join(".");
  return (path || "输入") + "：" + reason(error);
}

export function readRequest(data: unknown): Request {
  if (!validate(data)) throw new Error("System One：" + invalid(data, validate.errors ?? []));
  return data;
}
