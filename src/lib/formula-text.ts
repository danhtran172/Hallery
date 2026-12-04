/*
 * Typed formulas, Notion style: `if(prop("Điểm") >= 8, "Hay", "Thường")`, `prop("Tags").length()`,
 * `prop("Ngày").formatDate("DD/MM/YYYY")`, `[1, 2, 3].map(current * 2).sum()`.
 *
 * This file is only the syntax — text in, a tree out, or an error that says where. Running
 * the tree lives beside the block formulas in formula.ts, so both kinds share one idea of
 * what a value is, and a block formula can hold a typed one as one of its blocks.
 *
 * Accepted on top of Notion's own syntax: `=` for `==`, `//` line comments, and the
 * `{{notion:block_property:…}}` references Notion's API puts in an exported expression, so a
 * formula brought over from Notion can be pasted back in and work.
 */

export type Expr =
  | { t: "num"; v: number; at: number }
  | { t: "str"; v: string; at: number }
  | { t: "bool"; v: boolean; at: number }
  | { t: "list"; items: Expr[]; at: number }
  | { t: "ident"; name: string; at: number }
  /** A column, by the name typed in `prop("…")`, or by id from a Notion reference. */
  | { t: "prop"; name: string | null; id: string | null; at: number }
  /** A function call. A method call `a.f(b)` is the same call, `f(a, b)`. */
  | { t: "call"; fn: string; args: Expr[]; at: number }
  | { t: "unary"; op: "-" | "not"; a: Expr; at: number }
  | { t: "binary"; op: BinaryOp; a: Expr; b: Expr; at: number }
  | { t: "cond"; c: Expr; a: Expr; b: Expr; at: number };

export type BinaryOp = "+" | "-" | "*" | "/" | "%" | "^" | "==" | "!=" | ">" | "<" | ">=" | "<=" | "and" | "or";

/** A formula that cannot be read, and where (a character offset into the text). */
export class FormulaSyntaxError extends Error {
  readonly at: number;
  constructor(message: string, at: number) {
    super(message);
    this.at = at;
  }
}

/* ---------- Tokens ---------- */

type Token =
  | { k: "num"; v: number; at: number; end: number }
  | { k: "str"; v: string; at: number; end: number }
  | { k: "ident"; v: string; at: number; end: number }
  | { k: "ref"; v: string; at: number; end: number }
  | { k: "op"; v: string; at: number; end: number }
  | { k: "end"; at: number; end: number };

const OPERATORS = ["==", "!=", ">=", "<=", "&&", "||", "(", ")", "[", "]", ",", ".", "?", ":", "+", "-", "*", "/", "%", "^", ">", "<", "!", "="];
const IDENT_START = /[\p{L}_$]/u;
const IDENT_PART = /[\p{L}\p{N}_$]/u;
const NOTION_REF = "{{notion:block_property:";

const MAX_SOURCE = 4000;

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (src.startsWith("/*", i)) {
      const close = src.indexOf("*/", i + 2);
      if (close === -1) throw new FormulaSyntaxError("Chú thích /* chưa được đóng bằng */.", i);
      i = close + 2;
      continue;
    }
    if (src.startsWith("//", i)) {
      const newline = src.indexOf("\n", i);
      i = newline === -1 ? src.length : newline + 1;
      continue;
    }
    if (src.startsWith(NOTION_REF, i)) {
      const close = src.indexOf("}}", i);
      if (close === -1) throw new FormulaSyntaxError("Tham chiếu Notion chưa đóng bằng }}.", i);
      const id = src.slice(i + NOTION_REF.length, close).split(":")[0] ?? "";
      tokens.push({ k: "ref", v: safeDecode(id), at: i, end: close + 2 });
      i = close + 2;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      const match = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i));
      const text = match ? match[0] : ch;
      tokens.push({ k: "num", v: Number(text), at: i, end: i + text.length });
      i += text.length;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "“" || ch === "”") {
      // Smart quotes come from pasting out of a document; they open and close like plain ones.
      const closers = ch === "'" ? ["'"] : ['"', "”", "“"];
      let j = i + 1;
      let text = "";
      while (j < src.length && !closers.includes(src[j])) {
        if (src[j] === "\\" && j + 1 < src.length) {
          const next = src[j + 1];
          text += next === "n" ? "\n" : next === "t" ? "\t" : next;
          j += 2;
          continue;
        }
        text += src[j];
        j += 1;
      }
      if (j >= src.length) throw new FormulaSyntaxError("Chuỗi chữ chưa có dấu ngoặc kép đóng.", i);
      tokens.push({ k: "str", v: text, at: i, end: j + 1 });
      i = j + 1;
      continue;
    }
    if (IDENT_START.test(ch)) {
      let j = i + 1;
      while (j < src.length && IDENT_PART.test(src[j])) j += 1;
      tokens.push({ k: "ident", v: src.slice(i, j), at: i, end: j });
      i = j;
      continue;
    }
    const op = OPERATORS.find((candidate) => src.startsWith(candidate, i));
    if (!op) throw new FormulaSyntaxError(`Không hiểu ký tự “${ch}”.`, i);
    tokens.push({ k: "op", v: op, at: i, end: i + op.length });
    i += op.length;
  }
  tokens.push({ k: "end", at: src.length, end: src.length });
  return tokens;
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/* ---------- Parsing ---------- */

const MAX_DEPTH = 120;

/** Reads a typed formula into a tree. Throws FormulaSyntaxError with a position. */
export function parseExpression(src: string): Expr {
  if (src.length > MAX_SOURCE) throw new FormulaSyntaxError(`Công thức dài quá (tối đa ${MAX_SOURCE} ký tự).`, MAX_SOURCE);
  const tokens = tokenize(src);
  let pos = 0;
  let depth = 0;

  const peek = () => tokens[pos];
  const next = () => tokens[pos++];
  const isOp = (value: string) => {
    const token = peek();
    return token.k === "op" && token.v === value;
  };
  const isWord = (value: string) => {
    const token = peek();
    return token.k === "ident" && token.v === value;
  };
  const expect = (value: string, what: string) => {
    const token = peek();
    if (token.k === "op" && token.v === value) return next();
    throw new FormulaSyntaxError(`Thiếu ${what}.`, token.at);
  };
  const enter = (at: number) => {
    if (++depth > MAX_DEPTH) throw new FormulaSyntaxError("Công thức lồng quá sâu.", at);
  };

  function expression(): Expr {
    const token = peek();
    enter(token.at);
    const result = ternary();
    depth -= 1;
    return result;
  }

  function ternary(): Expr {
    const condition = or();
    if (!isOp("?")) return condition;
    const at = next().at;
    const whenTrue = expression();
    expect(":", "dấu : của biểu thức điều kiện … ? … : …");
    const whenFalse = expression();
    return { t: "cond", c: condition, a: whenTrue, b: whenFalse, at };
  }

  function or(): Expr {
    let left = and();
    while (isWord("or") || isOp("||")) {
      const at = next().at;
      left = { t: "binary", op: "or", a: left, b: and(), at };
    }
    return left;
  }

  function and(): Expr {
    let left = not();
    while (isWord("and") || isOp("&&")) {
      const at = next().at;
      left = { t: "binary", op: "and", a: left, b: not(), at };
    }
    return left;
  }

  function not(): Expr {
    if (isWord("not") || isOp("!")) {
      const at = next().at;
      enter(at);
      const operand = not();
      depth -= 1;
      return { t: "unary", op: "not", a: operand, at };
    }
    return compare();
  }

  function compare(): Expr {
    let left = sum();
    for (;;) {
      const token = peek();
      if (token.k !== "op" || !["==", "!=", ">", "<", ">=", "<=", "="].includes(token.v)) return left;
      next();
      const op = (token.v === "=" ? "==" : token.v) as BinaryOp;
      left = { t: "binary", op, a: left, b: sum(), at: token.at };
    }
  }

  function sum(): Expr {
    let left = product();
    for (;;) {
      const token = peek();
      if (token.k !== "op" || (token.v !== "+" && token.v !== "-")) return left;
      next();
      left = { t: "binary", op: token.v as BinaryOp, a: left, b: product(), at: token.at };
    }
  }

  function product(): Expr {
    let left = power();
    for (;;) {
      const token = peek();
      if (token.k !== "op" || (token.v !== "*" && token.v !== "/" && token.v !== "%")) return left;
      next();
      left = { t: "binary", op: token.v as BinaryOp, a: left, b: power(), at: token.at };
    }
  }

  function power(): Expr {
    const base = unary();
    if (!isOp("^")) return base;
    const at = next().at;
    enter(at);
    // Right to left, as in mathematics: 2 ^ 3 ^ 2 is 2 ^ 9.
    const exponent = power();
    depth -= 1;
    return { t: "binary", op: "^", a: base, b: exponent, at };
  }

  function unary(): Expr {
    if (isOp("-") || isOp("+")) {
      const token = next();
      enter(token.at);
      const operand = unary();
      depth -= 1;
      return token.k === "op" && token.v === "-" ? { t: "unary", op: "-", a: operand, at: token.at } : operand;
    }
    return postfix();
  }

  function args(): Expr[] {
    expect("(", "dấu (");
    const list: Expr[] = [];
    if (isOp(")")) {
      next();
      return list;
    }
    for (;;) {
      list.push(expression());
      if (isOp(",")) {
        next();
        continue;
      }
      expect(")", "dấu ) đóng lời gọi hàm");
      return list;
    }
  }

  function postfix(): Expr {
    let target = primary();
    while (isOp(".")) {
      next();
      const name = peek();
      if (name.k !== "ident") throw new FormulaSyntaxError("Sau dấu . phải là tên hàm, như .length().", name.at);
      next();
      // `x.length` without the brackets is read as `x.length()`.
      const rest = isOp("(") ? args() : [];
      target = call(name.v, [target, ...rest], name.at);
    }
    return target;
  }

  function call(fn: string, list: Expr[], at: number): Expr {
    if (fn === "prop") {
      const [name] = list;
      if (list.length !== 1 || name.t !== "str") {
        throw new FormulaSyntaxError('prop() cần đúng một tên cột trong ngoặc kép, như prop("Tên").', at);
      }
      return { t: "prop", name: name.v, id: null, at };
    }
    return { t: "call", fn, args: list, at };
  }

  function primary(): Expr {
    const token = peek();
    switch (token.k) {
      case "num":
        next();
        return { t: "num", v: token.v, at: token.at };
      case "str":
        next();
        return { t: "str", v: token.v, at: token.at };
      case "ref":
        next();
        return { t: "prop", name: null, id: token.v, at: token.at };
      case "ident": {
        next();
        if (token.v === "true" || token.v === "false") return { t: "bool", v: token.v === "true", at: token.at };
        if (isOp("(")) return call(token.v, args(), token.at);
        return { t: "ident", name: token.v, at: token.at };
      }
      case "op": {
        if (token.v === "(") {
          next();
          const inner = expression();
          expect(")", "dấu ) đóng ngoặc");
          return inner;
        }
        if (token.v === "[") {
          next();
          const items: Expr[] = [];
          if (!isOp("]")) {
            for (;;) {
              items.push(expression());
              if (isOp(",")) {
                next();
                continue;
              }
              break;
            }
          }
          expect("]", "dấu ] đóng danh sách");
          return { t: "list", items, at: token.at };
        }
        throw new FormulaSyntaxError(`Không mong đợi “${token.v}” ở đây.`, token.at);
      }
      case "end":
        throw new FormulaSyntaxError(pos === 0 ? "Công thức đang trống." : "Công thức kết thúc giữa chừng.", token.at);
    }
  }

  const tree = expression();
  const rest = peek();
  if (rest.k !== "end") {
    throw new FormulaSyntaxError(
      rest.k === "op" && rest.v === ")" ? "Thừa dấu )." : "Thừa phần phía sau — thiếu dấu , hoặc toán tử?",
      rest.at,
    );
  }
  return tree;
}

/** The problem with a typed formula, with the line and column it is at; null when it reads. */
export function expressionProblem(src: string): string | null {
  try {
    parseExpression(src);
    return null;
  } catch (error) {
    if (!(error instanceof FormulaSyntaxError)) throw error;
    const before = src.slice(0, error.at);
    const line = before.split("\n").length;
    const column = error.at - before.lastIndexOf("\n");
    return `${error.message} (dòng ${line}, cột ${column})`;
  }
}

/**
 * The text with every `prop("from")` changed to `prop("to")` — what renaming a column does to
 * the typed formulas that read it. Only the name inside prop() is touched; the rest of the
 * text, spacing and comments included, stays exactly as it was typed.
 */
export function renamePropInExpression(src: string, from: string, to: string): string {
  let tokens: Token[];
  try {
    tokens = tokenize(src);
  } catch {
    return src;
  }
  const edits: { at: number; end: number }[] = [];
  for (let index = 0; index + 3 < tokens.length; index += 1) {
    const [name, open, value, close] = tokens.slice(index, index + 4);
    if (
      name.k === "ident" &&
      name.v === "prop" &&
      open.k === "op" &&
      open.v === "(" &&
      value.k === "str" &&
      value.v === from &&
      close.k === "op" &&
      close.v === ")"
    ) {
      edits.push({ at: value.at, end: value.end });
    }
  }
  let out = src;
  for (const edit of edits.reverse()) out = `${out.slice(0, edit.at)}${JSON.stringify(to)}${out.slice(edit.end)}`;
  return out;
}

/**
 * Notion's exported form of a formula with its `{{notion:block_property:…}}` references
 * written as `prop("Name")`, so the reader sees names instead of ids.
 */
export function readableNotionExpression(src: string, nameOf: (id: string) => string | undefined): string {
  return src.replace(/\{\{notion:block_property:([^:}]*)[^}]*\}\}/g, (whole, id: string) => {
    const name = nameOf(safeDecode(id)) ?? nameOf(id);
    return name ? `prop(${JSON.stringify(name)})` : whole;
  });
}

/** Functions a typed formula can call, for the editor's cheat sheet: name, how to call it, what it does. */
export const EXPRESSION_FUNCTIONS: { group: string; items: { name: string; sample: string; hint: string }[] }[] = [
  {
    group: "Logic",
    items: [
      { name: "if", sample: 'if(prop("Điểm") >= 8, "Hay", "Thường")', hint: "Nếu … thì … không thì" },
      { name: "ifs", sample: 'ifs(x > 8, "A", x > 5, "B", "C")', hint: "Nhiều điều kiện nối nhau" },
      { name: "and / or / not", sample: "a and b, a or b, not a", hint: "Và, hoặc, phủ định" },
      { name: "empty", sample: 'empty(prop("Ghi chú"))', hint: "Đúng khi trống" },
      { name: "let / lets", sample: 'let(x, prop("Giá") * 2, x + 1)', hint: "Đặt tên cho một giá trị" },
    ],
  },
  {
    group: "Chữ",
    items: [
      { name: "concat / +", sample: 'prop("Họ") + " " + prop("Tên")', hint: "Nối chữ" },
      { name: "length", sample: 'prop("Tên").length()', hint: "Số ký tự / số phần tử" },
      { name: "contains", sample: 'contains(prop("Tên"), "abc")', hint: "Có chứa" },
      { name: "replace / replaceAll", sample: 'replaceAll(x, "-", " ")', hint: "Thay thế (nhận regex)" },
      { name: "lower / upper / trim", sample: "upper(x)", hint: "Hoa, thường, bỏ khoảng trắng" },
      { name: "substring / slice", sample: "substring(x, 0, 3)", hint: "Cắt một đoạn" },
      { name: "split / join", sample: 'split(x, ",").join(" · ")', hint: "Tách, nối danh sách" },
      { name: "padStart / repeat", sample: 'padStart(format(7), 3, "0")', hint: "Đệm, lặp chữ" },
      { name: "test / match", sample: 'test(x, "[0-9]+")', hint: "So khớp regex" },
      { name: "format / toNumber", sample: "format(12) + toNumber(\"3\")", hint: "Đổi kiểu" },
    ],
  },
  {
    group: "Số",
    items: [
      { name: "+ - * / % ^", sample: 'prop("Giá") * 1.1', hint: "Phép tính" },
      { name: "round / floor / ceil", sample: "round(x, 2)", hint: "Làm tròn" },
      { name: "min / max / sum / mean", sample: "max(a, b), sum([1, 2])", hint: "Lớn nhất, tổng, trung bình" },
      { name: "abs / sqrt / pow", sample: "sqrt(16)", hint: "Trị tuyệt đối, căn, luỹ thừa" },
    ],
  },
  {
    group: "Ngày",
    items: [
      { name: "dateAdd / dateSubtract", sample: 'dateAdd(prop("Ngày"), 7, "days")', hint: "Cộng / trừ (days, weeks, months, years…)" },
      { name: "dateBetween", sample: 'dateBetween(prop("Hạn"), prop("Bắt đầu"), "days")', hint: "Khoảng cách giữa hai ngày" },
      { name: "formatDate", sample: 'formatDate(prop("Ngày"), "DD/MM/YYYY")', hint: "Định dạng ngày" },
      { name: "year / month / date / day", sample: 'year(prop("Ngày"))', hint: "Năm, tháng, ngày, thứ (1 = T2)" },
      { name: "parseDate", sample: 'parseDate("2026-11-02")', hint: "Chữ → ngày" },
    ],
  },
  {
    group: "Danh sách",
    items: [
      { name: "map / filter", sample: 'prop("Tags").map(upper(current))', hint: "current = phần tử, index = vị trí" },
      { name: "find / some / every", sample: 'prop("Tags").some(current == "Hot")', hint: "Tìm, có ít nhất một, tất cả" },
      { name: "first / last / at", sample: "at(list, 0)", hint: "Lấy phần tử" },
      { name: "sort / reverse / unique", sample: 'prop("Tags").sort()', hint: "Sắp xếp, đảo, bỏ trùng" },
      { name: "includes", sample: 'includes(prop("Tags"), "Hot")', hint: "Danh sách có chứa" },
      { name: "[ … ]", sample: "[1, 2, 3]", hint: "Danh sách viết tay" },
    ],
  },
];
