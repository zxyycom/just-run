import {
  readBoolean,
  readBox,
  readChoice,
  readScore,
  type Predicate,
  type Target,
  type TextSpan,
  type TimeSpan,
} from "./answers.ts";
import { materials } from "./materials.ts";
import { validateCapabilities, type Family } from "./capabilities.ts";
import { checkSchema, RouteMismatch } from "./request.ts";
import { prepareValue, validateValue, type ValueQuestion } from "./values.ts";

export type Score = {
  score: string;
  levels?: string[];
  values?: number[];
  range?: [number, number];
};
type Granularity = "sentence" | "part";
type Selection = { limit?: number; fallback?: "boolean"; threshold?: number };
type Timed = Selection & {
  locate: string;
  media?: "audio" | "video";
  ranges: Record<string, [number, number]>;
  none?: string;
};
type Locate = Selection & { locate: string; media?: "image" | "text"; granularity?: Granularity };
type Basic =
  | { boolean: string; criteria?: Partial<Record<"true" | "false", string>> }
  | (Selection & { choice: string; options: Record<string, string> })
  | Score
  | Timed
  | Locate;

type FileInput = { file: string; sha256?: string };

export type PlanningRequest = {
  format: "vercel" | "openrouter";
  strict?: boolean;
  details?: boolean;
  attemptId?: string;
  provider?: string;
  account?: string;
  model: string;
  input: string | (string | FileInput)[];
  questions: Record<string, Basic | ValueQuestion>;
};

export type Request = PlanningRequest & { via?: Record<string, object> };

const variants = checkSchema.properties.questions.additionalProperties.oneOf;
const defaultLevels = variants.find(item => item.properties.score)?.properties.levels?.default;

function scale(id: string, question: Score) {
  const { levels = defaultLevels, values, range } = question;
  if (!levels) throw new Error("request.schema.json：缺少评分等级默认值");
  if (values && values.length !== levels.length) throw new Error(id + "：values 与 levels 数量不同");
  const points = values ?? range;
  if (points?.some((point, index) => index > 0 && point <= points[index - 1])) {
    throw new Error(id + "：分值须严格递增");
  }
  return [...levels];
}

function timeTarget(id: string, question: Timed, files: string[]) {
  const media = files.flatMap(type => {
    if (type.startsWith("audio/")) return ["audio" as const];
    if (type.startsWith("video/")) return ["video" as const];
    return [];
  });
  const matches = media.filter(type => !question.media || type === question.media);
  if (matches.length !== 1) {
    throw new Error(id + "：时间定位需要唯一目标；音视频混用时请指定 media: audio 或 video");
  }
  return matches[0];
}

function intervals(id: string, question: Timed, files: string[]) {
  const media = timeTarget(id, question, files);
  const origin = media === "audio" ? "音频文件起点后" : "视频文件起点后";
  const entries = Object.entries(question.ranges).sort((a, b) => a[1][0] - b[1][0]);
  const positions = new Map<string, TimeSpan>();
  const criteria: Record<string, string> = {};
  let end = 0;
  for (const [key, [from, to]] of entries) {
    if (from < end || from >= to) throw new Error(id + "." + key + "：起止秒数须非负、递增、互不重叠");
    end = to;
    positions.set(key, { startSeconds: from, endSeconds: to });
    criteria[key] = origin + " [" + from + ", " + to + ") 秒";
  }
  criteria.none = question.none ?? "未出现、不在候选区间或无法确定";
  // 独立判断没有 none 选项，须把用户给出的排除条件传给每个候选。
  const instructions = question.none && (question.limit ?? 1) > 1
    ? question.locate + "\nReject all candidates if: " + question.none
    : question.locate;
  return { instructions, criteria, target: { media, positions } };
}

function textGroup() {
  const positions = new Map<string, TextSpan>();
  const criteria: Record<string, string> = {};
  function mark(key: string, part: number, index: number, segment: string) {
    const quote = segment.trim();
    if (!quote) return "";
    const start = index + segment.length - segment.trimStart().length;
    positions.set(key, { part, start, end: start + quote.length, quote });
    criteria[key] = "[" + key + "]";
    return criteria[key];
  }
  return { criteria, positions, mark };
}

// 两种粒度都在原文上取偏移，编号只写入共用的发送副本。
function indexText(input: Request["input"], modes: Set<Granularity>) {
  const sentence = textGroup();
  const part = textGroup();
  const splitter = modes.has("sentence") ? new Intl.Segmenter("zh", { granularity: "sentence" }) : undefined;
  function markText(text: string, index: number) {
    let copy = modes.has("part") ? part.mark("p" + (index + 1), index, 0, text) : "";
    if (!splitter) return copy + text;
    for (const segment of splitter.segment(text)) {
      const key = "s" + (sentence.positions.size + 1);
      copy += sentence.mark(key, index, segment.index, segment.segment) + segment.segment;
    }
    return copy;
  }
  const materialInput = typeof input === "string"
    ? markText(input, 0)
    : input.map((item, index) => typeof item === "string" ? markText(item, index) : item);
  sentence.criteria.none = "没有符合的句子或无法确定";
  part.criteria.none = "没有符合的段落或无法确定";
  return { sentence, part, materialInput };
}

function targetsText(question: Locate, media: string[]) {
  return question.media === "text" || (!question.media && !media.length);
}

type Task = Pick<PlanningRequest, "input" | "questions">;

function textIndex(request: Task, media: string[]) {
  const modes = new Set<Granularity>();
  let explicit: string | undefined;
  for (const [id, question] of Object.entries(request.questions)) {
    if (!("locate" in question) || "ranges" in question) continue;
    if (targetsText(question, media)) {
      if (question.granularity) explicit ??= id;
      modes.add(question.granularity ?? "sentence");
    } else if (question.granularity !== undefined) {
      throw new Error(id + "：granularity 仅用于候选文本定位；混合材料请指定 media: text");
    }
  }
  if (modes.size && Array.isArray(request.input) && !request.input.some(item => typeof item === "string")) {
    throw new Error("文本定位需要至少一段文字");
  }
  // 同一份输入只分句一次，原生提取不构造候选副本。
  let cached: ReturnType<typeof indexText> | undefined;
  return (nativeSpans: boolean) => {
    if (nativeSpans && explicit) throw new RouteMismatch(explicit + "：granularity 仅用于候选文本定位");
    if (nativeSpans || !modes.size) return;
    return cached ??= indexText(request.input, modes);
  };
}

type Answers = Record<string, unknown>;
type WireQuestion = {
  type: string;
  instructions: string;
  criteria?: string[] | Record<string, string | number>;
};
type QuestionStep = {
  method: "native" | "choice" | "boolean";
  upstreamQuestions: number;
  candidates?: number;
  limit?: number;
  threshold?: number;
};
type Compilation = {
  wire: Map<string, WireQuestion>;
  steps?: Map<string, QuestionStep>;
  predicate: Predicate;
  family: Family | undefined;
  nativeSpans: boolean;
  split: boolean;
  media: string[];
  text?: ReturnType<typeof indexText>;
  candidates: number;
  nextName(): string;
};

function single<T>(
  plan: Compilation, id: string, question: WireQuestion, decode: (raw: unknown) => T,
  step: QuestionStep = { method: "native", upstreamQuestions: 1 },
) {
  plan.wire.set(id, question);
  plan.steps?.set(id, step);
  return (answers: Answers) => decode(answers[id]);
}

function independent(
  id: string,
  predicate: Predicate,
  selection: { limit: number; threshold: number },
  names: Map<string, string>,
  target?: Target,
) {
  return (answers: Answers) => {
    const probabilities: Record<string, number> = {};
    for (const [key, name] of names) {
      const item = readBoolean(id, predicate, answers[name]);
      if (item.type === "refusal") return item;
      probabilities[key] = item.probability;
    }
    const hits = [...names.keys()].filter(key => probabilities[key] >= selection.threshold);
    hits.sort((a, b) => probabilities[b] - probabilities[a]);
    const choices = hits.slice(0, selection.limit);
    const info = { choices, source: "boolean" as const, probabilities, limited: hits.length > choices.length };
    if (!target) return { ...info, type: "choice" as const };
    const locations = choices.map(key => {
      const position = target.positions.get(key);
      if (!position) throw new Error(id + "：缺少候选位置");
      return position;
    });
    return { ...info, type: "locate" as const, media: target.media, locations };
  };
}

function choose(
  plan: Compilation,
  id: string,
  selection: Selection,
  instructions: string,
  criteria: Record<string, string>,
  target?: Target,
) {
  // 定位的 none 计入候选总数，但不拆成独立判断。
  const candidates = Object.keys(criteria).length;
  plan.candidates += candidates;
  const limit = selection.limit ?? 1;
  if (limit === 1) {
    return single(plan, id, { type: "choice", instructions, criteria },
      raw => readChoice(id, criteria, target, raw),
      { method: target ? "choice" : "native", upstreamQuestions: 1, candidates, limit });
  }
  if (selection.fallback !== "boolean" || !plan.split) {
    throw new RouteMismatch(id + "：当前路线未确认支持原生多选；支持判断的路线可显式指定 fallback: boolean");
  }
  const options = Object.entries(criteria).filter(([key]) => !target || key !== "none");
  if (options.length > 64) throw new RouteMismatch(id + "：独立判断最多展开 64 个候选，请分段或使用原生定位");

  const threshold = selection.threshold ?? checkSchema.definitions.threshold.default;
  plan.steps?.set(id, { method: "boolean", upstreamQuestions: options.length, candidates, limit, threshold });
  const names = new Map<string, string>();
  for (const [key, option] of options) {
    const name = plan.nextName();
    names.set(key, name);
    plan.wire.set(name, {
      type: plan.predicate,
      instructions: "Question: " + instructions + "\nCandidate: " + option +
        "\nIs this candidate one of the correct answers to the question? Other answers may also be correct.",
    });
  }
  return independent(id, plan.predicate, { limit, threshold }, names, target);
}

function compileLocation(plan: Compilation, id: string, question: Locate) {
  if (plan.text && targetsText(question, plan.media)) {
    const { criteria, positions } = plan.text[question.granularity ?? "sentence"];
    return choose(plan, id, question, question.locate, criteria, { media: "text", positions });
  }
  if ((question.limit ?? 1) !== 1 || plan.family !== "box" ||
      plan.media.length !== 1 || !plan.media[0].startsWith("image/")) {
    throw new RouteMismatch(id + "：图片定位需要支持单框的型号、单张图片和 limit: 1");
  }
  return single(plan, id, { type: "box", instructions: question.locate }, raw => readBox(id, raw));
}

// 校验与型号无关的约束，保留可供多条路线共用的分值和时间区间。
function prepareQuestion(id: string, question: Basic | ValueQuestion, input: Task["input"], media: string[]) {
  if ("extract" in question || "forecast" in question || "estimate" in question) {
    validateValue(id, question);
    return (plan: Compilation) => compileNative(plan, id, question, input);
  }
  if ("boolean" in question) {
    const body = { instructions: question.boolean, ...(question.criteria && { criteria: question.criteria }) };
    return (plan: Compilation) => single(plan, id, { type: plan.predicate, ...body },
      raw => readBoolean(id, plan.predicate, raw));
  }
  if ("score" in question) {
    const levels = scale(id, question);
    const wire = { type: "score", instructions: question.score, criteria: levels };
    return (plan: Compilation) => single(plan, id, wire, raw => readScore(id, question, levels, raw));
  }
  return prepareSelection(id, question, input, media);
}

function prepareSelection(id: string, question: Extract<Basic, Selection>, input: Task["input"], media: string[]) {
  if (question.threshold !== undefined && ((question.limit ?? 1) === 1 || !question.fallback)) {
    throw new Error(id + "：threshold 只用于显式独立判断");
  }
  if ("choice" in question) {
    return (plan: Compilation) => choose(plan, id, question, question.choice, question.options);
  }
  if ("ranges" in question) {
    const { instructions, criteria, target } = intervals(id, question, media);
    return (plan: Compilation) => choose(plan, id, question, instructions, criteria, target);
  }
  if (!question.media && media.some(type => type.startsWith("audio/") || type.startsWith("video/"))) {
    throw new Error(id + "：音视频定位请提供候选秒区间 ranges");
  }
  return (plan: Compilation) => plan.nativeSpans
    ? compileNative(plan, id, question, input)
    : compileLocation(plan, id, question);
}

function compileNative(plan: Compilation, id: string, question: ValueQuestion | Locate, input: Request["input"]) {
  const source = typeof input === "string" ? input : input.length === 1 ? input[0] : undefined;
  if (typeof source !== "string") throw new RouteMismatch(id + "：当前原生提取只接受一段纯文本");
  const locate = "locate" in question;
  if (locate && question.threshold !== undefined) throw new RouteMismatch(id + "：threshold 只用于显式独立判断");
  const field = locate ? { extract: question.locate, limit: question.limit } : question;
  const value = prepareValue(id, plan.family, field, source, locate);
  return single(plan, id, value.question, value.read, {
    method: "native", upstreamQuestions: 1, ...("extract" in field && { limit: field.limit ?? 1 }),
  });
}

export function prepareTask(request: Task) {
  const parts = materials(request);
  const media = parts.flatMap(part => typeof part === "string" ? [] : [part.mediaType]);
  const questions = Object.entries(request.questions).map(([id, question]) =>
    [id, prepareQuestion(id, question, request.input, media)] as const
  );
  return { parts, media, questions, textIndex: textIndex(request, media) };
}

export function prepareQuestions(request: PlanningRequest, task: ReturnType<typeof prepareTask>, predicate: Predicate) {
  const { media } = task;
  const { family, split } = validateCapabilities(request, media);
  const nativeSpans = family === "clairic" || family === "scaledown";
  const text = task.textIndex(nativeSpans);
  let serial = 0;
  const plan: Compilation = {
    wire: new Map(),
    steps: request.details ? new Map() : undefined,
    predicate,
    family,
    nativeSpans,
    split,
    media,
    text,
    candidates: 0,
    nextName() {
      let name: string;
      do {
        name = "so" + ++serial;
      } while (Object.hasOwn(request.questions, name));
      return name;
    },
  };

  // 能力校验已排除跨族混题。原生定位即使给了 fallback 也不拆成独立判断。
  const readers = task.questions.map(([id, compile]) => [id, compile(plan)] as const);
  function decodeAnswers(answers: Answers) {
    return Object.fromEntries(readers.map(([id, read]) => [id, read(answers)]));
  }
  return {
    capability: family ? "registered" as const : "unverified" as const,
    questionPlan: plan.steps && Object.fromEntries(plan.steps),
    questions: Object.fromEntries(plan.wire),
    decodeAnswers,
    values: nativeSpans || family === "schematron",
    materialInput: text?.materialInput ?? request.input,
    candidates: plan.candidates,
  };
}
