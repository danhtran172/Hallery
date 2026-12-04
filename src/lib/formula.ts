/*
 * Formulas of a native gallery, built from blocks — or typed, Notion style.
 *
 * A formula is a tree: each block (if, join text, a loop, a property…) has fixed slots for
 * what goes inside it, so the editor only ever asks "what goes here?" — there is no syntax
 * to get wrong. Variables (`var abc = 123`) sit on top and every block below can read them.
 * One block holds typed text instead (`{ k: "expr" }`, syntax in formula-text.ts); a formula
 * that is nothing but that block is a typed formula, and the editor shows it as one.
 *
 * Pure on purpose: the server runs it when it builds a record's page, and the editor runs
 * the very same code in the browser for the live preview.
 */

import { colorLabel, parseColorValue } from "@/lib/color-value";
import { parseKeyValue } from "@/lib/key-value";
import { expressionProblem, parseExpression, renamePropInExpression, type Expr } from "@/lib/formula-text";

/* ---------- The tree ---------- */

export type CompareOp = "=" | "!=" | ">" | "<" | ">=" | "<=" | "contains";
export type MathOp = "+" | "-" | "*" | "/" | "%";
export type LoopMode = "join" | "sum" | "count" | "list";

export const FUNCTIONS = {
  length: { label: "Độ dài", args: ["của"], hint: "Số chữ của một đoạn chữ, hoặc số phần tử của một danh sách" },
  upper: { label: "Viết hoa", args: [""], hint: "abc → ABC" },
  lower: { label: "Viết thường", args: [""], hint: "ABC → abc" },
  trim: { label: "Bỏ khoảng trắng thừa", args: [""], hint: "Bỏ dấu cách ở đầu và cuối" },
  replace: { label: "Thay thế", args: ["trong", "tìm", "thay bằng"], hint: "Thay mọi chỗ khớp" },
  toText: { label: "Thành chữ", args: [""], hint: "Số, ngày, đúng/sai → chữ" },
  toNumber: { label: "Thành số", args: [""], hint: "“12,5” → 12.5" },
  round: { label: "Làm tròn", args: ["", "số chữ số lẻ"], hint: "Làm tròn tới số chữ số lẻ (để trống = 0)" },
  abs: { label: "Trị tuyệt đối", args: [""], hint: "-5 → 5" },
  empty: { label: "Trống?", args: [""], hint: "Đúng khi giá trị trống" },
  daysBetween: { label: "Số ngày giữa", args: ["từ", "đến"], hint: "Số ngày từ ngày thứ nhất tới ngày thứ hai" },
  addDays: { label: "Cộng ngày", args: ["ngày", "thêm (ngày)"], hint: "Ngày + số ngày (âm để lùi)" },
} as const;

export type FunctionName = keyof typeof FUNCTIONS;

export type FormulaNode =
  | { k: "text"; v: string }
  | { k: "num"; v: number }
  | { k: "bool"; v: boolean }
  | { k: "prop"; id: string }
  | { k: "var"; name: string }
  | { k: "concat"; parts: Slot[] }
  | { k: "if"; branches: { cond: Slot; then: Slot }[]; else: Slot }
  | { k: "cmp"; op: CompareOp; a: Slot; b: Slot }
  | { k: "logic"; op: "and" | "or"; parts: Slot[] }
  | { k: "not"; a: Slot }
  | { k: "math"; op: MathOp; a: Slot; b: Slot }
  | { k: "fn"; fn: FunctionName; args: Slot[] }
  | { k: "loop"; as: string; list: Slot; body: Slot; mode: LoopMode; sep: string }
  | { k: "range"; from: Slot; to: Slot }
  | { k: "split"; text: Slot; sep: string }
  /** A typed formula in Notion's syntax, e.g. `prop("Điểm") * 2`. */
  | { k: "expr"; src: string };

/** An empty slot is null: the block is there, what goes in it is not chosen yet. */
export type Slot = FormulaNode | null;

export type FormulaVariable = { name: string; value: Slot };

export type FormulaDoc = { v: 1; vars: FormulaVariable[]; result: Slot };

export const emptyFormula = (): FormulaDoc => ({ v: 1, vars: [], result: null });

/** A block as it is first dropped into a slot: its structure, with every slot still empty. */
export function blankNode(kind: FormulaNode["k"], extra?: { fn?: FunctionName; id?: string; name?: string }): FormulaNode {
  switch (kind) {
    case "text":
      return { k: "text", v: "" };
    case "num":
      return { k: "num", v: 0 };
    case "bool":
      return { k: "bool", v: true };
    case "prop":
      return { k: "prop", id: extra?.id ?? "" };
    case "var":
      return { k: "var", name: extra?.name ?? "" };
    case "concat":
      return { k: "concat", parts: [null, null] };
    case "if":
      return { k: "if", branches: [{ cond: null, then: null }], else: null };
    case "cmp":
      return { k: "cmp", op: "=", a: null, b: null };
    case "logic":
      return { k: "logic", op: "and", parts: [null, null] };
    case "not":
      return { k: "not", a: null };
    case "math":
      return { k: "math", op: "+", a: null, b: null };
    case "fn": {
      const fn = extra?.fn ?? "length";
      return { k: "fn", fn, args: FUNCTIONS[fn].args.map(() => null) };
    }
    case "loop":
      return { k: "loop", as: "x", list: null, body: null, mode: "join", sep: ", " };
    case "range":
      return { k: "range", from: { k: "num", v: 1 }, to: null };
    case "split":
      return { k: "split", text: null, sep: "," };
    case "expr":
      return { k: "expr", src: "" };
  }
}

/** A formula that is a single typed expression, as the typed editor holds it. */
export const typedFormula = (src: string): FormulaDoc => ({ v: 1, vars: [], result: { k: "expr", src } });

/** The text of a formula that is only typed text, or null for one built from blocks. */
export function typedSource(doc: FormulaDoc): string | null {
  return doc.vars.length === 0 && doc.result?.k === "expr" ? doc.result.src : null;
}

/* ---------- Checking what arrives from a form ---------- */

const MAX_NODES = 600;
const MAX_TEXT = 2000;
const NAME_RE = /^[\p{L}_][\p{L}\p{N}_]{0,39}$/u;

export const isValidVariableName = (name: string) => NAME_RE.test(name);

const COMPARE_OPS = new Set<string>(["=", "!=", ">", "<", ">=", "<=", "contains"]);
const MATH_OPS = new Set<string>(["+", "-", "*", "/", "%"]);
const LOOP_MODES = new Set<string>(["join", "sum", "count", "list"]);

class Invalid extends Error {}

/**
 * The formula a form sent, rebuilt field by field so nothing but the known shape is kept.
 * Returns null for anything that is not a formula.
 */
export function parseFormulaDoc(raw: unknown): FormulaDoc | null {
  let count = 0;
  const str = (value: unknown, max = MAX_TEXT) => (typeof value === "string" ? value.slice(0, max) : "");
  const slot = (value: unknown): Slot => {
    if (value === null || value === undefined) return null;
    if (typeof value !== "object" || Array.isArray(value)) throw new Invalid();
    if (++count > MAX_NODES) throw new Invalid();
    const node = value as Record<string, unknown>;
    const slots = (list: unknown, min: number) => {
      const parts = Array.isArray(list) ? list.slice(0, 50).map(slot) : [];
      while (parts.length < min) parts.push(null);
      return parts;
    };
    switch (node.k) {
      case "text":
        return { k: "text", v: str(node.v) };
      case "num":
        return { k: "num", v: typeof node.v === "number" && Number.isFinite(node.v) ? node.v : 0 };
      case "bool":
        return { k: "bool", v: node.v === true };
      case "prop":
        return { k: "prop", id: str(node.id, 100) };
      case "var":
        return { k: "var", name: str(node.name, 40) };
      case "concat":
        return { k: "concat", parts: slots(node.parts, 1) };
      case "if": {
        const branches = Array.isArray(node.branches)
          ? node.branches.slice(0, 20).map((branch) => {
              const entry = (branch ?? {}) as Record<string, unknown>;
              return { cond: slot(entry.cond), then: slot(entry.then) };
            })
          : [];
        if (!branches.length) branches.push({ cond: null, then: null });
        return { k: "if", branches, else: slot(node.else) };
      }
      case "cmp":
        return { k: "cmp", op: COMPARE_OPS.has(node.op as string) ? (node.op as CompareOp) : "=", a: slot(node.a), b: slot(node.b) };
      case "logic":
        return { k: "logic", op: node.op === "or" ? "or" : "and", parts: slots(node.parts, 2) };
      case "not":
        return { k: "not", a: slot(node.a) };
      case "math":
        return { k: "math", op: MATH_OPS.has(node.op as string) ? (node.op as MathOp) : "+", a: slot(node.a), b: slot(node.b) };
      case "fn": {
        if (typeof node.fn !== "string" || !(node.fn in FUNCTIONS)) throw new Invalid();
        const fn = node.fn as FunctionName;
        const args = FUNCTIONS[fn].args.map((_, index) => slot(Array.isArray(node.args) ? node.args[index] : null));
        return { k: "fn", fn, args };
      }
      case "loop": {
        const as = str(node.as, 40);
        return {
          k: "loop",
          as: isValidVariableName(as) ? as : "x",
          list: slot(node.list),
          body: slot(node.body),
          mode: LOOP_MODES.has(node.mode as string) ? (node.mode as LoopMode) : "join",
          sep: str(node.sep, 20),
        };
      }
      case "range":
        return { k: "range", from: slot(node.from), to: slot(node.to) };
      case "split":
        return { k: "split", text: slot(node.text), sep: str(node.sep, 20) };
      case "expr":
        return { k: "expr", src: str(node.src, 4000) };
      default:
        throw new Invalid();
    }
  };

  try {
    if (!raw || typeof raw !== "object") return null;
    const doc = raw as Record<string, unknown>;
    const vars = Array.isArray(doc.vars)
      ? doc.vars.slice(0, 30).map((entry) => {
          const variable = (entry ?? {}) as Record<string, unknown>;
          return { name: str(variable.name, 40).trim(), value: slot(variable.value) };
        })
      : [];
    return { v: 1, vars, result: slot(doc.result) };
  } catch (error) {
    if (error instanceof Invalid) return null;
    throw error;
  }
}

/** What would stop the formula from being saved, in the reader's words; null when none. */
export function formulaProblem(doc: FormulaDoc): string | null {
  const seen = new Set<string>();
  for (const variable of doc.vars) {
    if (!variable.name) return "Có biến chưa đặt tên.";
    if (!isValidVariableName(variable.name)) {
      return `Tên biến “${variable.name}” chỉ được có chữ, số và dấu _, không bắt đầu bằng số.`;
    }
    if (seen.has(variable.name)) return `Biến “${variable.name}” bị đặt trùng tên.`;
    seen.add(variable.name);
  }
  // A typed part that cannot be read would fail on every record; say so before saving.
  for (const src of typedParts(doc)) {
    if (!src.trim()) return "Có ô công thức gõ tay còn trống.";
    const problem = expressionProblem(src);
    if (problem) return problem;
  }
  return null;
}

/** Every typed expression in a formula, wherever it sits among the blocks. */
function typedParts(doc: FormulaDoc): string[] {
  const found: string[] = [];
  const walk = (value: unknown) => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (!value || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    if (node.k === "expr" && typeof node.src === "string") found.push(node.src);
    Object.values(node).forEach(walk);
  };
  walk(doc);
  return found;
}

/** The formula with every typed `prop("from")` reading `prop("to")` — a column was renamed. */
export function renamePropInFormula(doc: FormulaDoc, from: string, to: string): FormulaDoc {
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (!value || typeof value !== "object") return value;
    const node = value as Record<string, unknown>;
    if (node.k === "expr" && typeof node.src === "string") return { ...node, src: renamePropInExpression(node.src, from, to) };
    return Object.fromEntries(Object.entries(node).map(([key, entry]) => [key, walk(entry)]));
  };
  return walk(doc) as FormulaDoc;
}

/* ---------- Values ---------- */

/** A date as Notion gives it: the ISO text, and whether it carries a time. */
export class FormulaDate {
  readonly iso: string;
  readonly dateOnly: boolean;
  constructor(iso: string, dateOnly: boolean) {
    this.iso = iso;
    this.dateOnly = dateOnly;
  }
  get time() {
    return Date.parse(this.dateOnly ? `${this.iso}T00:00:00Z` : this.iso);
  }
}

export type FormulaValue = string | number | boolean | FormulaDate | null | FormulaValue[];

export class FormulaError extends Error {}

const pad = (value: number) => String(value).padStart(2, "0");

function dateText(date: FormulaDate): string {
  const [y, m, d] = date.iso.slice(0, 10).split("-");
  const day = `${d}/${m}/${y}`;
  return date.dateOnly ? day : `${day} ${date.iso.slice(11, 16)}`;
}

function numberText(value: number): string {
  if (!Number.isFinite(value)) return "";
  return String(Math.round(value * 1e10) / 1e10);
}

export function toText(value: FormulaValue): string {
  if (value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number") return numberText(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value instanceof FormulaDate) return dateText(value);
  return value.map(toText).filter((part) => part !== "").join(", ");
}

export function toNumber(value: FormulaValue): number | null {
  if (value === null) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value instanceof FormulaDate) return value.time;
  if (Array.isArray(value)) return value.length === 1 ? toNumber(value[0]) : null;
  const cleaned = value.trim().replace(/\s/g, "").replace(/,(?=\d{1,2}$)/, ".").replace(/,/g, "");
  if (cleaned === "") return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

function truthy(value: FormulaValue): boolean {
  if (value === null) return false;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") return value !== "";
  if (value instanceof FormulaDate) return true;
  return value.length > 0;
}

function isEmpty(value: FormulaValue): boolean {
  if (value === null) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

function toDate(value: FormulaValue): FormulaDate | null {
  if (value instanceof FormulaDate) return value;
  if (Array.isArray(value)) return value.length === 1 ? toDate(value[0]) : null;
  if (typeof value === "string") {
    const text = value.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return new FormulaDate(text, true);
    const vn = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (vn) return new FormulaDate(`${vn[3]}-${pad(Number(vn[2]))}-${pad(Number(vn[1]))}`, true);
    if (Number.isFinite(Date.parse(text))) return new FormulaDate(text, false);
  }
  return null;
}

function compare(op: CompareOp, a: FormulaValue, b: FormulaValue): boolean {
  if (op === "contains") {
    if (Array.isArray(a)) return a.some((entry) => toText(entry) === toText(b));
    return toText(a).toLowerCase().includes(toText(b).toLowerCase());
  }
  let order: number;
  const dateA = a instanceof FormulaDate ? a : null;
  const dateB = b instanceof FormulaDate ? b : null;
  const numA = typeof a === "number" || typeof a === "boolean" ? toNumber(a) : null;
  const numB = typeof b === "number" || typeof b === "boolean" ? toNumber(b) : null;
  if (dateA || dateB) {
    const left = toDate(a)?.time ?? NaN;
    const right = toDate(b)?.time ?? NaN;
    if (!Number.isFinite(left) || !Number.isFinite(right)) return op === "!=";
    order = left - right;
  } else if (numA !== null || numB !== null) {
    // A number against typed text: "10" is still ten.
    const left = numA ?? toNumber(a);
    const right = numB ?? toNumber(b);
    if (left === null || right === null) {
      if (op === "=") return isEmpty(a) && isEmpty(b);
      if (op === "!=") return !(isEmpty(a) && isEmpty(b));
      return false;
    }
    order = left - right;
  } else {
    const left = toText(a);
    const right = toText(b);
    if (op === "=") return left === right;
    if (op === "!=") return left !== right;
    order = left.localeCompare(right, "vi", { numeric: true });
  }
  switch (op) {
    case "=":
      return order === 0;
    case "!=":
      return order !== 0;
    case ">":
      return order > 0;
    case "<":
      return order < 0;
    case ">=":
      return order >= 0;
    case "<=":
      return order <= 0;
  }
}

/* ---------- Reading a record ---------- */

export type FormulaProperty = { id: string; name: string; type: string; config: Record<string, unknown> };

export type FormulaRecord = {
  /** Stored values by property id, in Notion's page-value shape. */
  values: Record<string, Record<string, unknown>>;
  createdAt: Date | string;
  updatedAt: Date | string;
};

const plain = (parts: unknown) =>
  Array.isArray(parts) ? parts.map((part) => (part as { plain_text?: string }).plain_text ?? "").join("") : "";

const iso = (value: Date | string) => (typeof value === "string" ? value : value.toISOString());

function dateValue(raw: unknown): FormulaDate | null {
  const start = (raw as { start?: unknown } | null)?.start;
  if (typeof start !== "string" || !start) return null;
  return new FormulaDate(start, /^\d{4}-\d{2}-\d{2}$/.test(start));
}

/** A record's stored value for one property, as a formula sees it. */
function propertyValue(property: FormulaProperty, record: FormulaRecord, run: Runner): FormulaValue {
  if (property.type === "created_time") return new FormulaDate(iso(record.createdAt), false);
  if (property.type === "last_edited_time") return new FormulaDate(iso(record.updatedAt), false);
  if (property.type === "formula") return run.property(property);
  const stored = record.values[property.id];
  const raw = stored && stored.type === property.type ? stored[property.type] : undefined;
  switch (property.type) {
    case "title":
    case "rich_text":
      return plain(raw);
    case "number":
      return typeof raw === "number" ? raw : null;
    case "checkbox":
      return raw === true;
    case "select":
    case "status":
      return (raw as { name?: string } | null)?.name ?? null;
    case "multi_select":
      return Array.isArray(raw) ? raw.map((option) => (option as { name: string }).name) : [];
    case "date":
      return dateValue(raw);
    case "url":
    case "email":
    case "phone_number":
      return typeof raw === "string" ? raw : null;
    case "files":
      return Array.isArray(raw) ? raw.map((file) => (file as { name?: string }).name ?? "") : [];
    case "relation":
    case "people":
      return Array.isArray(raw) ? raw.map((entry) => (entry as { id: string }).id) : [];
    case "unique_id": {
      const id = raw as { prefix?: string | null; number?: number | null } | undefined;
      if (id?.number === null || id?.number === undefined) return null;
      return id.prefix ? `${id.prefix}-${id.number}` : id.number;
    }
    case "color": {
      const label = colorLabel(parseColorValue(raw));
      return label || null;
    }
    case "key":
      return parseKeyValue(raw)?.text ?? null;
    case "category":
      // Records arrive with each category's name filled in (native-store resolves them).
      return Array.isArray(raw)
        ? raw.map((entry) => {
            const category = entry as { id?: string; name?: string };
            return category.name ?? category.id ?? "";
          })
        : [];
    case "rollup":
      return null;
    default:
      return null;
  }
}

/** A frozen formula value (one converted from Notion) as a formula value. */
function frozenFormula(stored: Record<string, unknown> | undefined): FormulaValue {
  const formula = stored?.formula as { type?: string; [key: string]: unknown } | undefined;
  if (!formula?.type) return null;
  if (formula.type === "date") return dateValue(formula.date);
  const value = formula[formula.type];
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? value : null;
}

/* ---------- Evaluating ---------- */

const MAX_STEPS = 50_000;
const MAX_LIST = 1000;
const MAX_OUTPUT = 10_000;

type Runner = { property: (property: FormulaProperty) => FormulaValue };

/** The Hallery formula a property's config holds, or null for one that is not ours. */
export function formulaOf(config: Record<string, unknown>): FormulaDoc | null {
  return config.hallery ? parseFormulaDoc(config.hallery) : null;
}

/**
 * Evaluates a formula for one record. Other formula properties it reads are evaluated too
 * (each once); a formula that ends up reading itself is an error, not a hang.
 */
export function evaluateFormula(
  doc: FormulaDoc,
  schema: FormulaProperty[],
  record: FormulaRecord,
  /** The property this formula belongs to, so reading itself is caught at once. */
  selfId?: string,
): { value: FormulaValue; error: string | null } {
  const byId = new Map(schema.map((property) => [property.id, property]));
  const byName = new Map(schema.map((property) => [property.name, property]));
  const byLooseName = new Map(schema.map((property) => [property.name.trim().toLowerCase(), property]));
  const cache = new Map<string, FormulaValue>();
  const visiting = new Set<string>(selfId ? [selfId] : []);
  let steps = 0;
  const tick = () => {
    if (++steps > MAX_STEPS) throw new FormulaError("Công thức chạy quá lâu (vòng lặp quá lớn?).");
  };
  /** A column a typed formula names: `prop("Tên")`, or a Notion reference by id. */
  const columnValue = (name: string | null, id: string | null): FormulaValue => {
    const property =
      (id !== null ? (byId.get(id) ?? schema.find((entry) => safeDecodeId(entry.id) === id)) : undefined) ??
      (name !== null ? (byName.get(name) ?? byLooseName.get(name.trim().toLowerCase())) : undefined);
    if (!property) throw new FormulaError(name !== null ? `Không có cột “${name}”.` : "Công thức đọc một cột đã bị xoá.");
    return propertyValue(property, record, runner);
  };

  const runner: Runner = {
    property(property) {
      if (cache.has(property.id)) return cache.get(property.id)!;
      const inner = formulaOf(property.config);
      if (!inner) return frozenFormula(record.values[property.id]);
      if (visiting.has(property.id)) throw new FormulaError(`Công thức “${property.name}” tự đọc lại chính nó.`);
      visiting.add(property.id);
      const value = runDoc(inner);
      visiting.delete(property.id);
      cache.set(property.id, value);
      return value;
    },
  };

  function runDoc(target: FormulaDoc): FormulaValue {
    const scope = new Map<string, FormulaValue>();
    for (const variable of target.vars) {
      if (!variable.name) continue;
      scope.set(variable.name, run(variable.value, scope));
    }
    return run(target.result, scope);
  }

  function list(value: FormulaValue): FormulaValue[] {
    if (Array.isArray(value)) return value;
    if (value === null || value === "") return [];
    return [value];
  }

  function run(node: Slot, scope: Map<string, FormulaValue>): FormulaValue {
    tick();
    if (!node) return null;
    const value = (slot: Slot) => run(slot, scope);
    switch (node.k) {
      case "text":
        return node.v;
      case "num":
        return node.v;
      case "bool":
        return node.v;
      case "prop": {
        const property = byId.get(node.id);
        if (!property) throw new FormulaError("Công thức đọc một cột đã bị xoá.");
        return propertyValue(property, record, runner);
      }
      case "var": {
        if (!scope.has(node.name)) throw new FormulaError(`Chưa có biến “${node.name}”.`);
        return scope.get(node.name)!;
      }
      case "concat": {
        const text = node.parts.map((part) => toText(value(part))).join("");
        if (text.length > MAX_OUTPUT) throw new FormulaError("Kết quả quá dài.");
        return text;
      }
      case "if": {
        for (const branch of node.branches) if (truthy(value(branch.cond))) return value(branch.then);
        return value(node.else);
      }
      case "cmp":
        return compare(node.op, value(node.a), value(node.b));
      case "logic":
        return node.op === "and"
          ? node.parts.every((part) => truthy(value(part)))
          : node.parts.some((part) => truthy(value(part)));
      case "not":
        return !truthy(value(node.a));
      case "math": {
        const left = toNumber(value(node.a)) ?? 0;
        const right = toNumber(value(node.b)) ?? 0;
        switch (node.op) {
          case "+":
            return left + right;
          case "-":
            return left - right;
          case "*":
            return left * right;
          case "/":
            if (right === 0) throw new FormulaError("Chia cho 0.");
            return left / right;
          case "%":
            if (right === 0) throw new FormulaError("Chia lấy dư cho 0.");
            return left % right;
        }
        return null;
      }
      case "fn":
        return callFunction(node.fn, node.args.map((arg) => value(arg)));
      case "loop": {
        const items = list(value(node.list));
        if (items.length > MAX_LIST) throw new FormulaError(`Danh sách quá dài để lặp (tối đa ${MAX_LIST}).`);
        const inner = new Map(scope);
        const results = items.map((item, index) => {
          inner.set(node.as, item);
          inner.set("vi_tri", index + 1);
          return run(node.body, inner);
        });
        if (node.mode === "list") return results;
        if (node.mode === "sum") return results.reduce<number>((sum, entry) => sum + (toNumber(entry) ?? 0), 0);
        if (node.mode === "count") return results.filter(truthy).length;
        const text = results.map(toText).join(node.sep);
        if (text.length > MAX_OUTPUT) throw new FormulaError("Kết quả quá dài.");
        return text;
      }
      case "range": {
        const from = Math.round(toNumber(value(node.from)) ?? 1);
        const to = Math.round(toNumber(value(node.to)) ?? from);
        const size = Math.abs(to - from) + 1;
        if (size > MAX_LIST) throw new FormulaError(`Dãy số quá dài (tối đa ${MAX_LIST} số).`);
        const step = to >= from ? 1 : -1;
        return Array.from({ length: size }, (_, index) => from + index * step);
      }
      case "split": {
        const text = toText(value(node.text));
        if (!text) return [];
        return (node.sep ? text.split(node.sep) : [...text]).map((part) => part.trim()).filter(Boolean);
      }
      case "expr":
        // Block variables are visible to the typed text, as names.
        return evalExpr(compiled(node.src), { tick, column: columnValue, vars: scope });
    }
  }

  try {
    return { value: runDoc(doc), error: null };
  } catch (error) {
    if (error instanceof FormulaError) return { value: null, error: error.message };
    if (error instanceof RangeError) return { value: null, error: "Công thức lồng quá sâu." };
    throw error;
  }
}

function callFunction(fn: FunctionName, args: FormulaValue[]): FormulaValue {
  const [a, b, c] = args;
  switch (fn) {
    case "length":
      return Array.isArray(a) ? a.length : [...toText(a)].length;
    case "upper":
      return toText(a).toLocaleUpperCase("vi");
    case "lower":
      return toText(a).toLocaleLowerCase("vi");
    case "trim":
      return toText(a).trim().replace(/\s+/g, " ");
    case "replace": {
      const find = toText(b);
      return find ? toText(a).split(find).join(toText(c)) : toText(a);
    }
    case "toText":
      return toText(a);
    case "toNumber":
      return toNumber(a);
    case "round": {
      const number = toNumber(a);
      if (number === null) return null;
      const digits = Math.max(0, Math.min(10, Math.round(toNumber(b) ?? 0)));
      const factor = 10 ** digits;
      return Math.round(number * factor) / factor;
    }
    case "abs": {
      const number = toNumber(a);
      return number === null ? null : Math.abs(number);
    }
    case "empty":
      return isEmpty(a);
    case "daysBetween": {
      const from = toDate(a);
      const to = toDate(b);
      if (!from || !to) return null;
      return Math.round((to.time - from.time) / 86_400_000);
    }
    case "addDays": {
      const date = toDate(a);
      const days = toNumber(b) ?? 0;
      if (!date) return null;
      const moved = new Date(date.time + days * 86_400_000);
      if (date.dateOnly) {
        return new FormulaDate(`${moved.getUTCFullYear()}-${pad(moved.getUTCMonth() + 1)}-${pad(moved.getUTCDate())}`, true);
      }
      return new FormulaDate(moved.toISOString(), false);
    }
  }
}

/* ---------- Typed formulas ---------- */

/** Parsed typed formulas, by their text — a gallery runs the same few on every record. */
const COMPILED = new Map<string, Expr>();

function compiled(src: string): Expr {
  let tree = COMPILED.get(src);
  if (!tree) {
    try {
      tree = parseExpression(src);
    } catch (error) {
      throw new FormulaError(error instanceof Error ? error.message : "Không đọc được công thức.");
    }
    if (COMPILED.size > 500) COMPILED.clear();
    COMPILED.set(src, tree);
  }
  return tree;
}

function safeDecodeId(id: string): string {
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}

type ExprEnv = {
  tick: () => void;
  column: (name: string | null, id: string | null) => FormulaValue;
  vars: Map<string, FormulaValue>;
};

const MAX_REGEX_INPUT = 5000;

function regexOf(pattern: string, global: boolean, literalFallback = false): RegExp {
  if (pattern.length > 200) throw new FormulaError("Mẫu regex dài quá (tối đa 200 ký tự).");
  try {
    return new RegExp(pattern, global ? "gu" : "u");
  } catch {
    if (literalFallback) return new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), global ? "gu" : "u");
    throw new FormulaError(`Mẫu regex “${pattern}” không hợp lệ.`);
  }
}

function capText(text: string): string {
  if (text.length > MAX_OUTPUT) throw new FormulaError("Kết quả quá dài.");
  return text;
}

function numbersOf(values: FormulaValue[]): number[] {
  return values.flatMap((value) => (Array.isArray(value) ? numbersOf(value) : [toNumber(value)])).filter((n): n is number => n !== null);
}

/** A date's calendar parts: as written for a bare date, in Vietnam time for a moment. */
function partsOf(date: FormulaDate) {
  const shifted = new Date(date.dateOnly ? date.time : date.time + 7 * 3_600_000);
  return {
    y: shifted.getUTCFullYear(),
    m: shifted.getUTCMonth() + 1,
    d: shifted.getUTCDate(),
    h: shifted.getUTCHours(),
    min: shifted.getUTCMinutes(),
    s: shifted.getUTCSeconds(),
    weekday: shifted.getUTCDay(),
    /** Milliseconds on the same wall clock, comparable across bare dates and moments. */
    local: shifted.getTime(),
  };
}

function bareDate(y: number, m: number, d: number): FormulaDate {
  const value = new Date(Date.UTC(y, m - 1, d));
  return new FormulaDate(`${value.getUTCFullYear()}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}`, true);
}

/** A moment from Vietnam wall-clock milliseconds. */
const momentFromLocal = (local: number) => new FormulaDate(new Date(local - 7 * 3_600_000).toISOString(), false);

const UNIT_MS: Record<string, number> = { week: 604_800_000, day: 86_400_000, hour: 3_600_000, minute: 60_000, second: 1000, millisecond: 1 };

function unitOf(raw: FormulaValue): string {
  const text = toText(raw).trim().toLowerCase().replace(/s$/, "");
  if (!["year", "quarter", "month", "week", "day", "hour", "minute", "second", "millisecond"].includes(text)) {
    throw new FormulaError(`Đơn vị “${toText(raw)}” không hợp lệ — dùng "days", "weeks", "months", "years", "hours"…`);
  }
  return text;
}

function addToDate(date: FormulaDate, amount: number, unit: string): FormulaDate {
  const parts = partsOf(date);
  if (unit === "year" || unit === "quarter" || unit === "month") {
    const months = Math.trunc(amount) * (unit === "year" ? 12 : unit === "quarter" ? 3 : 1);
    const total = parts.y * 12 + (parts.m - 1) + months;
    const y = Math.floor(total / 12);
    const m = (total % 12) + 1;
    // The 31st of a shorter month lands on its last day, not in the next month.
    const d = Math.min(parts.d, new Date(Date.UTC(y, m, 0)).getUTCDate());
    if (date.dateOnly) return bareDate(y, m, d);
    return momentFromLocal(Date.UTC(y, m - 1, d, parts.h, parts.min, parts.s));
  }
  if (date.dateOnly && (unit === "day" || unit === "week")) {
    return bareDate(parts.y, parts.m, parts.d + Math.trunc(amount) * (unit === "week" ? 7 : 1));
  }
  return momentFromLocal(parts.local + amount * UNIT_MS[unit]);
}

function dateBetween(a: FormulaDate, b: FormulaDate, unit: string): number {
  const left = partsOf(a);
  const right = partsOf(b);
  if (unit === "year" || unit === "quarter" || unit === "month") {
    let months = (left.y - right.y) * 12 + (left.m - right.m);
    const leftRest = left.local - Date.UTC(left.y, left.m - 1, 1);
    const rightRest = right.local - Date.UTC(right.y, right.m - 1, 1);
    if (months > 0 && leftRest < rightRest) months -= 1;
    if (months < 0 && leftRest > rightRest) months += 1;
    return Math.trunc(months / (unit === "year" ? 12 : unit === "quarter" ? 3 : 1));
  }
  return Math.trunc((left.local - right.local) / UNIT_MS[unit]);
}

const WEEKDAYS = ["Chủ Nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy"];
const WEEKDAYS_SHORT = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];

/** Day.js-style tokens, as Notion's formatDate takes them: YYYY MM DD HH mm ss, dddd, [literal]. */
function formatDate(date: FormulaDate, format: string): string {
  const p = partsOf(date);
  const h12 = p.h % 12 === 0 ? 12 : p.h % 12;
  return format.replace(/\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|M|dddd|ddd|DD|D|HH|H|hh|h|mm|m|ss|s|A|a/g, (token, literal?: string) => {
    if (literal !== undefined) return literal;
    switch (token) {
      case "YYYY":
        return String(p.y);
      case "YY":
        return String(p.y).slice(-2);
      case "MMMM":
        return `Tháng ${p.m}`;
      case "MMM":
        return `Th${p.m}`;
      case "MM":
        return pad(p.m);
      case "M":
        return String(p.m);
      case "dddd":
        return WEEKDAYS[p.weekday];
      case "ddd":
        return WEEKDAYS_SHORT[p.weekday];
      case "DD":
        return pad(p.d);
      case "D":
        return String(p.d);
      case "HH":
        return pad(p.h);
      case "H":
        return String(p.h);
      case "hh":
        return pad(h12);
      case "h":
        return String(h12);
      case "mm":
        return pad(p.min);
      case "m":
        return String(p.min);
      case "ss":
        return pad(p.s);
      case "s":
        return String(p.s);
      case "A":
        return p.h < 12 ? "AM" : "PM";
      default:
        return p.h < 12 ? "am" : "pm";
    }
  });
}

function isoWeek(date: FormulaDate): number {
  const p = partsOf(date);
  const day = new Date(Date.UTC(p.y, p.m - 1, p.d));
  const weekday = day.getUTCDay() || 7;
  day.setUTCDate(day.getUTCDate() + 4 - weekday);
  const yearStart = Date.UTC(day.getUTCFullYear(), 0, 1);
  return Math.ceil(((day.getTime() - yearStart) / 86_400_000 + 1) / 7);
}

const collatorVi = new Intl.Collator("vi", { numeric: true, sensitivity: "base" });

function sortValues(items: FormulaValue[]): FormulaValue[] {
  const sorted = [...items];
  if (sorted.every((item) => typeof item === "number")) return sorted.sort((a, b) => (a as number) - (b as number));
  if (sorted.every((item) => item instanceof FormulaDate)) return sorted.sort((a, b) => (a as FormulaDate).time - (b as FormulaDate).time);
  return sorted.sort((a, b) => collatorVi.compare(toText(a), toText(b)));
}

function needDate(value: FormulaValue, fn: string): FormulaDate {
  const date = toDate(value);
  if (!date) throw new FormulaError(`${fn}() cần một ngày.`);
  return date;
}

function needList(value: FormulaValue): FormulaValue[] {
  if (Array.isArray(value)) return value;
  if (value === null || value === "") return [];
  return [value];
}

/** Functions whose arguments are worked out only as needed (branches, loop bodies, names). */
const LAZY_FUNCTIONS = new Set(["if", "ifs", "and", "or", "let", "lets", "map", "filter", "find", "findIndex", "some", "every", "count"]);

function evalExpr(node: Expr, env: ExprEnv): FormulaValue {
  env.tick();
  const run = (inner: Expr) => evalExpr(inner, env);
  switch (node.t) {
    case "num":
      return node.v;
    case "str":
      return node.v;
    case "bool":
      return node.v;
    case "list":
      if (node.items.length > MAX_LIST) throw new FormulaError(`Danh sách quá dài (tối đa ${MAX_LIST}).`);
      return node.items.map(run);
    case "prop":
      return env.column(node.name, node.id);
    case "ident": {
      if (env.vars.has(node.name)) return env.vars.get(node.name)!;
      if (node.name === "current" || node.name === "index") {
        throw new FormulaError(`“${node.name}” chỉ dùng được bên trong map(), filter(), find()…`);
      }
      throw new FormulaError(`Không có biến “${node.name}”. Tên cột thì viết prop("${node.name}").`);
    }
    case "cond":
      return truthy(run(node.c)) ? run(node.a) : run(node.b);
    case "unary": {
      const value = run(node.a);
      if (node.op === "not") return !truthy(value);
      return -(toNumber(value) ?? 0);
    }
    case "binary": {
      if (node.op === "and") return truthy(run(node.a)) && truthy(run(node.b));
      if (node.op === "or") return truthy(run(node.a)) || truthy(run(node.b));
      const a = run(node.a);
      const b = run(node.b);
      switch (node.op) {
        case "==":
          return compare("=", a, b);
        case "!=":
          return compare("!=", a, b);
        case ">":
        case "<":
        case ">=":
        case "<=":
          return compare(node.op, a, b);
        case "+": {
          if (Array.isArray(a) && Array.isArray(b)) return [...a, ...b];
          if (typeof a === "string" || typeof b === "string") return capText(toText(a) + toText(b));
          if (a instanceof FormulaDate || b instanceof FormulaDate) throw new FormulaError("Cộng ngày thì dùng dateAdd(ngày, số, \"days\").");
          return (toNumber(a) ?? 0) + (toNumber(b) ?? 0);
        }
        case "-":
          if (a instanceof FormulaDate || b instanceof FormulaDate) {
            throw new FormulaError("Trừ hai ngày thì dùng dateBetween(ngày1, ngày2, \"days\").");
          }
          return (toNumber(a) ?? 0) - (toNumber(b) ?? 0);
        case "*":
          return (toNumber(a) ?? 0) * (toNumber(b) ?? 0);
        case "/": {
          const right = toNumber(b) ?? 0;
          if (right === 0) throw new FormulaError("Chia cho 0.");
          return (toNumber(a) ?? 0) / right;
        }
        case "%": {
          const right = toNumber(b) ?? 0;
          if (right === 0) throw new FormulaError("Chia lấy dư cho 0.");
          return (toNumber(a) ?? 0) % right;
        }
        case "^":
          return (toNumber(a) ?? 0) ** (toNumber(b) ?? 0);
      }
      return null;
    }
    case "call":
      return LAZY_FUNCTIONS.has(node.fn) ? callLazy(node.fn, node.args, env) : callTyped(node.fn, node.args.map(run));
  }
}

/** Runs `body` once per item of `listExpr`, with `current` and `index` (from 0) bound. */
function eachItem(listExpr: Expr | undefined, body: Expr | undefined, env: ExprEnv, fn: string) {
  if (!listExpr || !body) throw new FormulaError(`${fn}() cần một danh sách và một biểu thức, như list.${fn}(current > 1).`);
  const items = needList(evalExpr(listExpr, env));
  if (items.length > MAX_LIST) throw new FormulaError(`Danh sách quá dài để lặp (tối đa ${MAX_LIST}).`);
  return {
    items,
    at: (index: number) => {
      const vars = new Map(env.vars);
      vars.set("current", items[index]);
      vars.set("index", index);
      return evalExpr(body, { ...env, vars });
    },
  };
}

function callLazy(fn: string, args: Expr[], env: ExprEnv): FormulaValue {
  const run = (inner: Expr | undefined) => (inner ? evalExpr(inner, env) : null);
  switch (fn) {
    case "if":
      if (args.length < 2) throw new FormulaError("if() cần ít nhất điều kiện và giá trị: if(điều kiện, khi đúng, khi sai).");
      return truthy(run(args[0])) ? run(args[1]) : run(args[2]);
    case "ifs": {
      for (let index = 0; index + 1 < args.length; index += 2) if (truthy(run(args[index]))) return run(args[index + 1]);
      return args.length % 2 === 1 ? run(args[args.length - 1]) : null;
    }
    case "and":
      return args.every((arg) => truthy(run(arg)));
    case "or":
      return args.some((arg) => truthy(run(arg)));
    case "let":
    case "lets": {
      if (args.length < 3 || args.length % 2 === 0) throw new FormulaError(`${fn}() viết là ${fn}(tên, giá trị, …, kết quả).`);
      const vars = new Map(env.vars);
      for (let index = 0; index + 1 < args.length; index += 2) {
        const name = args[index];
        if (name.t !== "ident") throw new FormulaError(`Tên biến trong ${fn}() phải là một chữ, không có ngoặc kép.`);
        vars.set(name.name, evalExpr(args[index + 1], { ...env, vars }));
      }
      return evalExpr(args[args.length - 1], { ...env, vars });
    }
    case "map": {
      const loop = eachItem(args[0], args[1], env, fn);
      return loop.items.map((_, index) => loop.at(index));
    }
    case "filter": {
      const loop = eachItem(args[0], args[1], env, fn);
      return loop.items.filter((_, index) => truthy(loop.at(index)));
    }
    case "find": {
      const loop = eachItem(args[0], args[1], env, fn);
      const found = loop.items.findIndex((_, index) => truthy(loop.at(index)));
      return found === -1 ? null : loop.items[found];
    }
    case "findIndex": {
      const loop = eachItem(args[0], args[1], env, fn);
      return loop.items.findIndex((_, index) => truthy(loop.at(index)));
    }
    case "some": {
      const loop = eachItem(args[0], args[1], env, fn);
      return loop.items.some((_, index) => truthy(loop.at(index)));
    }
    case "every": {
      const loop = eachItem(args[0], args[1], env, fn);
      return loop.items.every((_, index) => truthy(loop.at(index)));
    }
    case "count": {
      if (args.length < 2) return needList(run(args[0])).length;
      const loop = eachItem(args[0], args[1], env, fn);
      return loop.items.filter((_, index) => truthy(loop.at(index))).length;
    }
  }
  return null;
}

function callTyped(fn: string, args: FormulaValue[]): FormulaValue {
  const [a, b, c] = args;
  const num = (value: FormulaValue) => toNumber(value) ?? 0;
  switch (fn) {
    /* logic */
    case "not":
      return !truthy(a);
    case "empty":
      return isEmpty(a);
    case "equal":
      return compare("=", a, b);
    case "unequal":
      return compare("!=", a, b);
    case "larger":
      return compare(">", a, b);
    case "largerEq":
      return compare(">=", a, b);
    case "smaller":
      return compare("<", a, b);
    case "smallerEq":
      return compare("<=", a, b);

    /* text */
    case "concat":
      if (args.some(Array.isArray)) return args.flatMap((value) => needList(value));
      return capText(args.map(toText).join(""));
    case "join":
      // Notion 2: join(list, separator). Notion 1: join(separator, text, text…).
      if (Array.isArray(a)) return capText(a.map(toText).join(toText(b)));
      return capText(args.slice(1).map(toText).join(toText(a)));
    case "length":
      return Array.isArray(a) ? a.length : [...toText(a)].length;
    case "contains":
    case "includes":
      if (Array.isArray(a)) return a.some((entry) => compare("=", entry, b));
      return toText(a).toLowerCase().includes(toText(b).toLowerCase());
    case "startsWith":
      return toText(a).startsWith(toText(b));
    case "endsWith":
      return toText(a).endsWith(toText(b));
    case "test":
      return regexOf(toText(b), false).test(toText(a).slice(0, MAX_REGEX_INPUT));
    case "match":
      return [...toText(a).slice(0, MAX_REGEX_INPUT).matchAll(regexOf(toText(b), true))].slice(0, MAX_LIST).map((m) => m[0]);
    case "replace":
      return capText(toText(a).slice(0, MAX_REGEX_INPUT).replace(regexOf(toText(b), false, true), toText(c)));
    case "replaceAll":
      return capText(toText(a).slice(0, MAX_REGEX_INPUT).replace(regexOf(toText(b), true, true), toText(c)));
    case "lower":
      return toText(a).toLocaleLowerCase("vi");
    case "upper":
      return toText(a).toLocaleUpperCase("vi");
    case "trim":
      return toText(a).trim();
    case "repeat": {
      const times = Math.max(0, Math.min(1000, Math.trunc(num(b))));
      return capText(toText(a).repeat(times));
    }
    case "padStart":
    case "padEnd": {
      const width = Math.max(0, Math.min(MAX_OUTPUT, Math.trunc(num(b))));
      const filler = c === undefined || c === null ? " " : toText(c);
      return fn === "padStart" ? toText(a).padStart(width, filler) : toText(a).padEnd(width, filler);
    }
    case "substring": {
      const text = toText(a);
      return text.substring(Math.trunc(num(b)), c === undefined || c === null ? undefined : Math.trunc(num(c)));
    }
    case "slice": {
      const end = c === undefined || c === null ? undefined : Math.trunc(num(c));
      if (Array.isArray(a)) return a.slice(Math.trunc(num(b)), end);
      return toText(a).slice(Math.trunc(num(b)), end);
    }
    case "split": {
      const text = toText(a);
      if (!text) return [];
      const sep = b === undefined || b === null ? "" : toText(b);
      return (sep ? text.split(sep) : [...text]).slice(0, MAX_LIST);
    }
    case "format":
    case "toText":
    case "style":
    case "unstyle":
    case "link":
      return toText(a);
    case "toNumber":
      return toNumber(a);

    /* numbers */
    case "add":
      return typeof a === "string" || typeof b === "string" ? capText(toText(a) + toText(b)) : num(a) + num(b);
    case "subtract":
      return num(a) - num(b);
    case "multiply":
      return num(a) * num(b);
    case "divide":
      if (num(b) === 0) throw new FormulaError("Chia cho 0.");
      return num(a) / num(b);
    case "mod":
      if (num(b) === 0) throw new FormulaError("Chia lấy dư cho 0.");
      return num(a) % num(b);
    case "pow":
      return num(a) ** num(b);
    case "min":
    case "max": {
      const numbers = numbersOf(args);
      if (!numbers.length) return null;
      return fn === "min" ? Math.min(...numbers) : Math.max(...numbers);
    }
    case "sum":
      return numbersOf(args).reduce((total, value) => total + value, 0);
    case "mean": {
      const numbers = numbersOf(args);
      return numbers.length ? numbers.reduce((total, value) => total + value, 0) / numbers.length : null;
    }
    case "median": {
      const numbers = numbersOf(args).sort((x, y) => x - y);
      if (!numbers.length) return null;
      const middle = Math.floor(numbers.length / 2);
      return numbers.length % 2 ? numbers[middle] : (numbers[middle - 1] + numbers[middle]) / 2;
    }
    case "abs":
      return toNumber(a) === null ? null : Math.abs(num(a));
    case "round":
    case "floor":
    case "ceil": {
      const value = toNumber(a);
      if (value === null) return null;
      const factor = 10 ** Math.max(0, Math.min(10, Math.round(toNumber(b) ?? 0)));
      const method = fn === "round" ? Math.round : fn === "floor" ? Math.floor : Math.ceil;
      return method(value * factor) / factor;
    }
    case "sqrt":
      return Math.sqrt(num(a));
    case "cbrt":
      return Math.cbrt(num(a));
    case "exp":
      return Math.exp(num(a));
    case "ln":
      return Math.log(num(a));
    case "log10":
      return Math.log10(num(a));
    case "log2":
      return Math.log2(num(a));
    case "sign":
      return Math.sign(num(a));
    case "pi":
      return Math.PI;
    case "e":
      return Math.E;

    /* dates */
    case "now":
    case "today":
      throw new FormulaError(
        `Hallery không có ${fn}(): công thức chỉ tính lại khi item thay đổi, nên giá trị sẽ cũ dần. Dùng cột Ngày tạo / Sửa lần cuối thay thế.`,
      );
    case "dateAdd":
    case "dateSubtract": {
      const date = needDate(a, fn);
      const amount = num(b) * (fn === "dateSubtract" ? -1 : 1);
      return addToDate(date, amount, unitOf(c ?? "days"));
    }
    case "dateBetween":
      return dateBetween(needDate(a, fn), needDate(b, fn), unitOf(c ?? "days"));
    case "formatDate": {
      const date = needDate(a, fn);
      const format = b === undefined || b === null ? (date.dateOnly ? "DD/MM/YYYY" : "DD/MM/YYYY HH:mm") : toText(b);
      return formatDate(date, format);
    }
    case "parseDate":
      return toDate(a);
    case "dateStart":
    case "dateEnd":
      return toDate(a);
    case "minute":
      return partsOf(needDate(a, fn)).min;
    case "hour":
      return partsOf(needDate(a, fn)).h;
    case "day":
      // Notion counts the week from Monday = 1 to Sunday = 7.
      return partsOf(needDate(a, fn)).weekday || 7;
    case "date":
      return partsOf(needDate(a, fn)).d;
    case "week":
      return isoWeek(needDate(a, fn));
    case "month":
      return partsOf(needDate(a, fn)).m;
    case "year":
      return partsOf(needDate(a, fn)).y;
    case "timestamp":
      return needDate(a, fn).time;
    case "fromTimestamp": {
      const ms = toNumber(a);
      if (ms === null || !Number.isFinite(new Date(ms).getTime())) return null;
      return new FormulaDate(new Date(ms).toISOString(), false);
    }
    case "daysBetween":
    case "addDays":
      return callFunction(fn as FunctionName, args);

    /* lists */
    case "at": {
      const list = needList(a);
      const index = Math.trunc(num(b));
      return list.at(index) ?? null;
    }
    case "first":
      return needList(a)[0] ?? null;
    case "last":
      return needList(a).at(-1) ?? null;
    case "sort":
      return sortValues(needList(a));
    case "reverse":
      return Array.isArray(a) ? [...a].reverse() : [...toText(a)].reverse().join("");
    case "unique": {
      const seen = new Set<string>();
      return needList(a).filter((entry) => {
        const key = `${typeof entry}:${toText(entry)}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }
    case "flat":
      return needList(a).flatMap((entry) => (Array.isArray(entry) ? entry : [entry]));
    case "list":
      return args;
    case "prop":
      throw new FormulaError('prop() cần tên cột trong ngoặc kép, như prop("Tên").');
  }
  throw new FormulaError(`Không có hàm “${fn}()”.`);
}

/** A formula's result in Notion's formula value shape — what the gallery draws, sorts and filters. */
export function formulaResponse(value: FormulaValue): Record<string, unknown> {
  if (typeof value === "number") return { type: "number", number: Number.isFinite(value) ? value : null };
  if (typeof value === "boolean") return { type: "boolean", boolean: value };
  if (value instanceof FormulaDate) return { type: "date", date: { start: value.iso, end: null, time_zone: null } };
  const text = toText(value);
  return { type: "string", string: text === "" ? null : text };
}

/* ---------- Reading a formula back as text ---------- */

const MATH_SIGNS: Record<MathOp, string> = { "+": "+", "-": "-", "*": "*", "/": "/", "%": "%" };
const COMPARE_SIGNS: Record<CompareOp, string> = { "=": "==", "!=": "!=", ">": ">", "<": "<", ">=": ">=", "<=": "<=", contains: "contains" };

/** The formula as one line of Notion-like text — for a tooltip, and for the schema's `expression`. */
export function formulaToText(doc: FormulaDoc, propertyName: (id: string) => string): string {
  const quote = (text: string) => JSON.stringify(text);
  const show = (node: Slot): string => {
    if (!node) return "…";
    switch (node.k) {
      case "text":
        return quote(node.v);
      case "num":
        return numberText(node.v);
      case "bool":
        return node.v ? "true" : "false";
      case "prop":
        return `prop(${quote(propertyName(node.id))})`;
      case "var":
        return node.name || "…";
      case "concat":
        return `concat(${node.parts.map(show).join(", ")})`;
      case "if":
        return node.branches.length === 1
          ? `if(${show(node.branches[0].cond)}, ${show(node.branches[0].then)}, ${show(node.else)})`
          : `ifs(${node.branches.map((branch) => `${show(branch.cond)}, ${show(branch.then)}`).join(", ")}, ${show(node.else)})`;
      case "cmp":
        return node.op === "contains" ? `contains(${show(node.a)}, ${show(node.b)})` : `${show(node.a)} ${COMPARE_SIGNS[node.op]} ${show(node.b)}`;
      case "logic":
        return `(${node.parts.map(show).join(node.op === "and" ? " and " : " or ")})`;
      case "not":
        return `not ${show(node.a)}`;
      case "math":
        return `(${show(node.a)} ${MATH_SIGNS[node.op]} ${show(node.b)})`;
      case "fn":
        return `${node.fn}(${node.args.map(show).join(", ")})`;
      case "loop": {
        const each = `${show(node.list)}.map(${node.as} => ${show(node.body)})`;
        if (node.mode === "sum") return `${each}.sum()`;
        if (node.mode === "count") return `${each}.filter(v => v).length()`;
        if (node.mode === "list") return each;
        return `${each}.join(${quote(node.sep)})`;
      }
      case "range":
        return `range(${show(node.from)}, ${show(node.to)})`;
      case "split":
        return `split(${show(node.text)}, ${quote(node.sep)})`;
      case "expr":
        return node.src.trim() ? node.src.replace(/\s*\n\s*/g, " ").trim() : "…";
    }
  };
  const vars = doc.vars.map((variable) => `var ${variable.name || "…"} = ${show(variable.value)}`);
  return [...vars, show(doc.result)].join("; ");
}
