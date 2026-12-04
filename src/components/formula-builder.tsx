"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { Icon } from "@/components/icons";
import { toast } from "@/components/toaster";
import { saveFormula } from "@/app/galleries/[galleryId]/native-actions";
import {
  FUNCTIONS,
  blankNode,
  emptyFormula,
  evaluateFormula,
  formulaOf,
  formulaProblem,
  formulaResponse,
  formulaToText,
  isValidVariableName,
  toText,
  typedFormula,
  typedSource,
  type CompareOp,
  type FormulaDoc,
  type FormulaNode,
  type FormulaProperty,
  type FormulaRecord,
  type FunctionName,
  type LoopMode,
  type MathOp,
  type Slot,
} from "@/lib/formula";
import { useDismiss } from "@/lib/use-dismiss";
import { confirmDialog, confirmDiscard } from "@/components/confirm-dialog";
import { EXPRESSION_FUNCTIONS, expressionProblem, readableNotionExpression } from "@/lib/formula-text";

/*
 * The formula editor: blocks with their slots already laid out. Picking "Nếu" drops in
 * "Nếu … thì … không thì …" with three empty slots; each slot is filled by picking again.
 * Nothing is typed but names, words and numbers, so there is no syntax to get wrong.
 */

export type FormulaSample = FormulaRecord & { id: string; title: string };

type Scope = { properties: FormulaProperty[]; vars: string[]; selfId: string };

/** The implicit variable a loop gives its body besides the item: which turn it is, from 1. */
const LOOP_INDEX = "vi_tri";

/* ---------- Block catalogue ---------- */

type Tone = "logic" | "text" | "math" | "list" | "date" | "value";

const TONES: Record<Tone, string> = {
  logic: "bg-amber-50 text-amber-800",
  text: "bg-emerald-50 text-emerald-800",
  math: "bg-orange-50 text-orange-800",
  list: "bg-pink-50 text-pink-800",
  date: "bg-sky-50 text-sky-800",
  value: "bg-stone-50 text-stone-700",
};

type CatalogueEntry = { group: string; label: string; hint: string; tone: Tone; make: () => FormulaNode };

const fnEntry = (fn: FunctionName, group: string, tone: Tone): CatalogueEntry => ({
  group,
  label: FUNCTIONS[fn].label,
  hint: FUNCTIONS[fn].hint,
  tone,
  make: () => blankNode("fn", { fn }),
});

const BLOCKS: CatalogueEntry[] = [
  { group: "Giá trị", label: "Chữ", hint: "Một đoạn chữ gõ sẵn", tone: "value", make: () => blankNode("text") },
  { group: "Giá trị", label: "Số", hint: "Một con số", tone: "value", make: () => blankNode("num") },
  { group: "Giá trị", label: "Đúng / Sai", hint: "true hoặc false", tone: "value", make: () => blankNode("bool") },
  {
    group: "Giá trị",
    label: "Công thức gõ",
    hint: 'Gõ như Notion: prop("Điểm") * 2, if(…), .map(…)',
    tone: "value",
    make: () => blankNode("expr"),
  },
  { group: "Logic", label: "Nếu … thì … không thì", hint: "if — chọn kết quả theo điều kiện", tone: "logic", make: () => blankNode("if") },
  { group: "Logic", label: "So sánh", hint: "=, ≠, >, <, chứa", tone: "logic", make: () => blankNode("cmp") },
  { group: "Logic", label: "Và", hint: "Đúng khi mọi điều kiện đều đúng", tone: "logic", make: () => ({ k: "logic", op: "and", parts: [null, null] }) },
  { group: "Logic", label: "Hoặc", hint: "Đúng khi có một điều kiện đúng", tone: "logic", make: () => ({ k: "logic", op: "or", parts: [null, null] }) },
  { group: "Logic", label: "Không phải", hint: "Đảo đúng ↔ sai", tone: "logic", make: () => blankNode("not") },
  fnEntry("empty", "Logic", "logic"),
  { group: "Chữ", label: "Ghép chuỗi", hint: "concat — nối nhiều phần thành một đoạn chữ", tone: "text", make: () => blankNode("concat") },
  fnEntry("length", "Chữ", "text"),
  fnEntry("upper", "Chữ", "text"),
  fnEntry("lower", "Chữ", "text"),
  fnEntry("trim", "Chữ", "text"),
  fnEntry("replace", "Chữ", "text"),
  fnEntry("toText", "Chữ", "text"),
  { group: "Toán", label: "Phép tính", hint: "+  −  ×  ÷  chia lấy dư", tone: "math", make: () => blankNode("math") },
  fnEntry("round", "Toán", "math"),
  fnEntry("abs", "Toán", "math"),
  fnEntry("toNumber", "Toán", "math"),
  { group: "Danh sách & lặp", label: "Lặp qua danh sách", hint: "loop — làm một việc cho từng phần tử", tone: "list", make: () => blankNode("loop") },
  { group: "Danh sách & lặp", label: "Dãy số", hint: "1, 2, 3 … n — để lặp n lần", tone: "list", make: () => blankNode("range") },
  { group: "Danh sách & lặp", label: "Tách chữ", hint: "“a, b, c” → danh sách a / b / c", tone: "list", make: () => blankNode("split") },
  fnEntry("daysBetween", "Ngày", "date"),
  fnEntry("addDays", "Ngày", "date"),
];

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d").toLowerCase();

/* ---------- Editing helpers ---------- */

/** Every reference to variable `from` renamed to `to`, leaving loops that shadow it alone. */
function renameVariable<T>(value: T, from: string, to: string): T {
  if (Array.isArray(value)) return value.map((entry) => renameVariable(entry, from, to)) as T;
  if (!value || typeof value !== "object") return value;
  const node = value as Record<string, unknown>;
  if (node.k === "var" && node.name === from) return { ...node, name: to } as T;
  const next: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(node)) {
    next[key] = node.k === "loop" && node.as === from && key === "body" ? entry : renameVariable(entry, from, to);
  }
  return next as T;
}

/* ---------- Slots and blocks ---------- */

function SlotView({ node, onChange, scope, hint }: { node: Slot; onChange: (node: Slot) => void; scope: Scope; hint?: string }) {
  if (!node) return <EmptySlot hint={hint} onPick={onChange} scope={scope} />;
  return <NodeView node={node} onChange={onChange} scope={scope} />;
}

function EmptySlot({ hint, onPick, scope }: { hint?: string; onPick: (node: FormulaNode) => void; scope: Scope }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);
  useDismiss(wrapRef, open, () => setOpen(false));
  return (
    <span ref={wrapRef} className="relative inline-flex">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="inline-flex h-7 items-center gap-1 rounded-lg border border-dashed border-line-strong bg-surface px-2 text-xs text-muted hover:border-brand hover:text-brand"
      >
        <Icon name="plus" className="size-3" />
        {hint ?? "chọn"}
      </button>
      {open && (
        <BlockMenu
          scope={scope}
          onPick={(node) => {
            setOpen(false);
            onPick(node);
          }}
        />
      )}
    </span>
  );
}

function BlockMenu({ scope, onPick }: { scope: Scope; onPick: (node: FormulaNode) => void }) {
  const [query, setQuery] = useState("");
  const entries: CatalogueEntry[] = [
    ...scope.vars.map((name) => ({
      group: "Biến",
      label: name,
      hint: name === LOOP_INDEX ? "Lượt lặp thứ mấy (1, 2, 3…)" : "Giá trị đã đặt tên",
      tone: "value" as const,
      make: (): FormulaNode => ({ k: "var", name }),
    })),
    ...scope.properties
      .filter((property) => property.id !== scope.selfId)
      .map((property) => ({
        group: "Cột của item",
        label: property.name,
        hint: "",
        tone: "value" as const,
        make: (): FormulaNode => ({ k: "prop", id: property.id }),
      })),
    ...BLOCKS,
  ];
  const wanted = fold(query.trim());
  const shown = wanted ? entries.filter((entry) => fold(`${entry.label} ${entry.hint}`).includes(wanted)) : entries;
  const groups = [...new Set(shown.map((entry) => entry.group))];

  return (
    <div data-block-menu className="popover absolute top-full left-0 z-50 mt-1 flex max-h-80 w-72 flex-col overflow-hidden p-1.5">
      <input
        autoFocus
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            if (shown[0]) onPick(shown[0].make());
          }
        }}
        placeholder="Tìm khối, cột, biến…"
        aria-label="Tìm khối"
        className="input input-sm mb-1 shrink-0"
      />
      <div className="min-h-0 overflow-y-auto">
        {groups.map((group) => (
          <div key={group} className="py-0.5">
            <p className="px-2 pt-1.5 pb-0.5 text-[11px] font-semibold tracking-wide text-faint uppercase">{group}</p>
            {shown
              .filter((entry) => entry.group === group)
              .map((entry) => (
                <button
                  key={`${group}:${entry.label}`}
                  type="button"
                  onClick={() => onPick(entry.make())}
                  className="flex w-full flex-col items-start rounded-lg px-2 py-1.5 text-left hover:bg-subtle"
                >
                  <span className="text-[13px] text-ink">{entry.label}</span>
                  {entry.hint && <span className="text-[11px] leading-snug text-muted">{entry.hint}</span>}
                </button>
              ))}
          </div>
        ))}
        {shown.length === 0 && <p className="px-2 py-2 text-xs text-faint">Không có khối nào khớp.</p>}
      </div>
    </div>
  );
}

function Block({
  tone,
  title,
  onRemove,
  vertical = false,
  children,
}: {
  tone: Tone;
  title?: string;
  onRemove: () => void;
  vertical?: boolean;
  children: React.ReactNode;
}) {
  return (
    <span
      className={`group/block relative inline-flex max-w-full rounded-xl py-1 pr-6 pl-2 ring-1 ring-line ${TONES[tone]} ${
        vertical ? "flex-col items-start gap-1.5 py-1.5" : "flex-wrap items-center gap-1.5"
      }`}
    >
      {title && <span className="text-xs font-semibold">{title}</span>}
      {children}
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Bỏ khối ${title ?? ""}`.trim()}
        title="Bỏ khối này"
        className="absolute top-1 right-1 rounded-md p-0.5 opacity-40 hover:bg-black/10 hover:opacity-100 focus-visible:opacity-100"
      >
        <Icon name="x" className="size-3" />
      </button>
    </span>
  );
}

/** A word between slots: "thì", "trong", "đến"… */
const Word = ({ children }: { children: React.ReactNode }) => <span className="text-xs font-semibold">{children}</span>;

const smallInput = "h-7 rounded-lg border border-line-strong bg-surface px-1.5 text-xs text-ink outline-none focus:border-brand";

function NodeView({ node, onChange, scope }: { node: FormulaNode; onChange: (node: Slot) => void; scope: Scope }) {
  const remove = () => onChange(null);
  const sub = (slot: Slot, set: (next: Slot) => void, hint?: string, inner: Scope = scope) => (
    <SlotView node={slot} onChange={set} scope={inner} hint={hint} />
  );

  switch (node.k) {
    case "expr": {
      const problem = node.src.trim() ? expressionProblem(node.src) : null;
      return (
        <Block tone="value" title="ƒ" onRemove={remove}>
          <input
            value={node.src}
            onChange={(event) => onChange({ ...node, src: event.target.value })}
            size={Math.max(12, Math.min(60, node.src.length + 2))}
            placeholder='prop("Điểm") * 2'
            aria-label="Công thức gõ"
            aria-invalid={Boolean(problem)}
            title={problem ?? "Gõ như công thức Notion"}
            className={`${smallInput} font-mono ${problem ? "border-red-600" : ""}`}
          />
        </Block>
      );
    }
    case "text":
      return (
        <Block tone="value" onRemove={remove}>
          <span className="text-xs text-faint">“</span>
          <input
            value={node.v}
            onChange={(event) => onChange({ ...node, v: event.target.value })}
            size={Math.max(3, Math.min(40, node.v.length + 1))}
            placeholder="chữ"
            aria-label="Chữ"
            className={smallInput}
          />
          <span className="text-xs text-faint">”</span>
        </Block>
      );
    case "num":
      return (
        <Block tone="value" onRemove={remove}>
          <input
            type="number"
            step="any"
            value={Number.isFinite(node.v) ? node.v : 0}
            onChange={(event) => onChange({ ...node, v: event.target.valueAsNumber || 0 })}
            aria-label="Số"
            className={`${smallInput} w-20`}
          />
        </Block>
      );
    case "bool":
      return (
        <Block tone="value" onRemove={remove}>
          <select
            value={node.v ? "1" : "0"}
            onChange={(event) => onChange({ ...node, v: event.target.value === "1" })}
            aria-label="Đúng hay sai"
            className={smallInput}
          >
            <option value="1">Đúng</option>
            <option value="0">Sai</option>
          </select>
        </Block>
      );
    case "prop": {
      const known = scope.properties.some((property) => property.id === node.id);
      return (
        <span className="group/block relative inline-flex items-center rounded-lg bg-sky-100 py-0.5 pr-6 pl-1 text-sky-800 ring-1 ring-line">
          <select
            value={known ? node.id : ""}
            onChange={(event) => onChange({ ...node, id: event.target.value })}
            aria-label="Cột"
            className="h-6 max-w-48 cursor-pointer rounded-md bg-transparent px-1 text-xs font-medium outline-none"
          >
            {!known && <option value="">(cột đã xoá)</option>}
            {scope.properties
              .filter((property) => property.id !== scope.selfId)
              .map((property) => (
                <option key={property.id} value={property.id}>
                  {property.name}
                </option>
              ))}
          </select>
          <RemoveDot onRemove={remove} />
        </span>
      );
    }
    case "var": {
      const known = scope.vars.includes(node.name);
      return (
        <span
          className={`group/block relative inline-flex items-center rounded-lg py-0.5 pr-6 pl-1 ring-1 ${
            known ? "bg-purple-100 text-purple-800 ring-line" : "bg-red-50 text-red-700 ring-red-600"
          }`}
        >
          <select
            value={node.name}
            onChange={(event) => onChange({ ...node, name: event.target.value })}
            aria-label="Biến"
            className="h-6 max-w-40 cursor-pointer rounded-md bg-transparent px-1 font-mono text-xs font-medium outline-none"
          >
            {!known && <option value={node.name}>{node.name || "(chưa chọn)"} — không còn</option>}
            {scope.vars.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <RemoveDot onRemove={remove} />
        </span>
      );
    }
    case "concat":
      return (
        <Block tone="text" title="Ghép" onRemove={remove}>
          {node.parts.map((part, index) => (
            <span key={index} className="inline-flex items-center gap-1">
              {index > 0 && <span className="text-xs opacity-60">+</span>}
              {sub(part, (next) => onChange({ ...node, parts: node.parts.map((entry, at) => (at === index ? next : entry)) }), "phần")}
              {node.parts.length > 1 && part === null && (
                <button
                  type="button"
                  onClick={() => onChange({ ...node, parts: node.parts.filter((_, at) => at !== index) })}
                  aria-label="Bỏ phần này"
                  className="rounded p-0.5 opacity-50 hover:opacity-100"
                >
                  <Icon name="x" className="size-3" />
                </button>
              )}
            </span>
          ))}
          <AddButton onClick={() => onChange({ ...node, parts: [...node.parts, null] })}>phần</AddButton>
        </Block>
      );
    case "if":
      return (
        <Block tone="logic" onRemove={remove} vertical>
          {node.branches.map((branch, index) => {
            const setBranch = (patch: Partial<typeof branch>) =>
              onChange({ ...node, branches: node.branches.map((entry, at) => (at === index ? { ...entry, ...patch } : entry)) });
            return (
              <span key={index} className="flex flex-col gap-1">
                <span className="flex flex-wrap items-center gap-1.5">
                  <Word>{index === 0 ? "Nếu" : "Nếu không, nếu"}</Word>
                  {sub(branch.cond, (cond) => setBranch({ cond }), "điều kiện")}
                  {index > 0 && (
                    <button
                      type="button"
                      onClick={() => onChange({ ...node, branches: node.branches.filter((_, at) => at !== index) })}
                      aria-label="Bỏ nhánh này"
                      title="Bỏ nhánh này"
                      className="rounded p-0.5 opacity-50 hover:opacity-100"
                    >
                      <Icon name="trash" className="size-3" />
                    </button>
                  )}
                </span>
                <span className="flex flex-wrap items-center gap-1.5 pl-4">
                  <Word>thì</Word>
                  {sub(branch.then, (then) => setBranch({ then }), "kết quả")}
                </span>
              </span>
            );
          })}
          <AddButton onClick={() => onChange({ ...node, branches: [...node.branches, { cond: null, then: null }] })}>
            nhánh “nếu không, nếu”
          </AddButton>
          <span className="flex flex-wrap items-center gap-1.5">
            <Word>Không thì</Word>
            {sub(node.else, (next) => onChange({ ...node, else: next }), "kết quả")}
          </span>
        </Block>
      );
    case "cmp":
      return (
        <Block tone="logic" onRemove={remove}>
          {sub(node.a, (a) => onChange({ ...node, a }))}
          <select
            value={node.op}
            onChange={(event) => onChange({ ...node, op: event.target.value as CompareOp })}
            aria-label="Phép so sánh"
            className={smallInput}
          >
            <option value="=">bằng</option>
            <option value="!=">khác</option>
            <option value=">">lớn hơn</option>
            <option value="<">nhỏ hơn</option>
            <option value=">=">lớn hơn hoặc bằng</option>
            <option value="<=">nhỏ hơn hoặc bằng</option>
            <option value="contains">chứa</option>
          </select>
          {sub(node.b, (b) => onChange({ ...node, b }))}
        </Block>
      );
    case "logic":
      return (
        <Block tone="logic" onRemove={remove}>
          {node.parts.map((part, index) => (
            <span key={index} className="inline-flex items-center gap-1.5">
              {index > 0 && (
                <select
                  value={node.op}
                  onChange={(event) => onChange({ ...node, op: event.target.value === "or" ? "or" : "and" })}
                  aria-label="Và hay hoặc"
                  className={smallInput}
                >
                  <option value="and">và</option>
                  <option value="or">hoặc</option>
                </select>
              )}
              {sub(part, (next) => onChange({ ...node, parts: node.parts.map((entry, at) => (at === index ? next : entry)) }), "điều kiện")}
            </span>
          ))}
          <AddButton onClick={() => onChange({ ...node, parts: [...node.parts, null] })}>điều kiện</AddButton>
        </Block>
      );
    case "not":
      return (
        <Block tone="logic" title="Không phải" onRemove={remove}>
          {sub(node.a, (a) => onChange({ ...node, a }), "điều kiện")}
        </Block>
      );
    case "math":
      return (
        <Block tone="math" onRemove={remove}>
          {sub(node.a, (a) => onChange({ ...node, a }), "số")}
          <select
            value={node.op}
            onChange={(event) => onChange({ ...node, op: event.target.value as MathOp })}
            aria-label="Phép tính"
            className={`${smallInput} font-semibold`}
          >
            <option value="+">+</option>
            <option value="-">−</option>
            <option value="*">×</option>
            <option value="/">÷</option>
            <option value="%">chia lấy dư</option>
          </select>
          {sub(node.b, (b) => onChange({ ...node, b }), "số")}
        </Block>
      );
    case "fn": {
      const spec = FUNCTIONS[node.fn];
      const tone: Tone =
        node.fn === "daysBetween" || node.fn === "addDays"
          ? "date"
          : node.fn === "round" || node.fn === "abs" || node.fn === "toNumber"
            ? "math"
            : node.fn === "empty"
              ? "logic"
              : "text";
      return (
        <Block tone={tone} title={spec.label} onRemove={remove}>
          {node.args.map((arg, index) => (
            <span key={index} className="inline-flex items-center gap-1.5">
              {spec.args[index] && <Word>{spec.args[index]}</Word>}
              {sub(arg, (next) => onChange({ ...node, args: node.args.map((entry, at) => (at === index ? next : entry)) }))}
            </span>
          ))}
        </Block>
      );
    }
    case "loop": {
      const inner: Scope = { ...scope, vars: [...new Set([...scope.vars, node.as, LOOP_INDEX])] };
      return (
        <Block tone="list" onRemove={remove} vertical>
          <span className="flex flex-wrap items-center gap-1.5">
            <Word>Lặp qua mỗi</Word>
            <input
              value={node.as}
              onChange={(event) => {
                const as = event.target.value.replace(/\s/g, "");
                onChange({ ...node, as, body: as && node.as ? renameVariable(node.body, node.as, as) : node.body });
              }}
              size={Math.max(2, node.as.length + 1)}
              aria-label="Tên biến của từng phần tử"
              className={`${smallInput} font-mono ${isValidVariableName(node.as) ? "" : "border-red-600"}`}
            />
            <Word>trong</Word>
            {sub(node.list, (list) => onChange({ ...node, list }), "danh sách")}
          </span>
          <span className="flex flex-wrap items-center gap-1.5 pl-4">
            <Word>làm</Word>
            {sub(node.body, (body) => onChange({ ...node, body }), `việc với ${node.as || "x"}`, inner)}
          </span>
          <span className="flex flex-wrap items-center gap-1.5">
            <Word>rồi</Word>
            <select
              value={node.mode}
              onChange={(event) => onChange({ ...node, mode: event.target.value as LoopMode })}
              aria-label="Gộp kết quả"
              className={smallInput}
            >
              <option value="join">nối thành chữ</option>
              <option value="sum">cộng tổng</option>
              <option value="count">đếm số lần đúng</option>
              <option value="list">giữ thành danh sách</option>
            </select>
            {node.mode === "join" && (
              <>
                <Word>cách nhau bởi</Word>
                <input
                  value={node.sep}
                  onChange={(event) => onChange({ ...node, sep: event.target.value })}
                  size={Math.max(2, node.sep.length + 1)}
                  aria-label="Dấu ngăn cách"
                  className={`${smallInput} font-mono`}
                />
              </>
            )}
          </span>
        </Block>
      );
    }
    case "range":
      return (
        <Block tone="list" title="Dãy số từ" onRemove={remove}>
          {sub(node.from, (from) => onChange({ ...node, from }), "số")}
          <Word>đến</Word>
          {sub(node.to, (to) => onChange({ ...node, to }), "số")}
        </Block>
      );
    case "split":
      return (
        <Block tone="list" title="Tách" onRemove={remove}>
          {sub(node.text, (text) => onChange({ ...node, text }), "chữ")}
          <Word>theo dấu</Word>
          <input
            value={node.sep}
            onChange={(event) => onChange({ ...node, sep: event.target.value })}
            size={Math.max(2, node.sep.length + 1)}
            aria-label="Dấu để tách"
            className={`${smallInput} font-mono`}
          />
        </Block>
      );
  }
}

function RemoveDot({ onRemove }: { onRemove: () => void }) {
  return (
    <button
      type="button"
      onClick={onRemove}
      aria-label="Bỏ"
      title="Bỏ"
      className="absolute top-1/2 right-1 -translate-y-1/2 rounded-md p-0.5 opacity-40 hover:bg-black/10 hover:opacity-100"
    >
      <Icon name="x" className="size-3" />
    </button>
  );
}

function AddButton({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex h-6 items-center gap-0.5 rounded-md px-1.5 text-[11px] font-medium opacity-70 hover:bg-black/5 hover:opacity-100"
    >
      <Icon name="plus" className="size-3" />
      {children}
    </button>
  );
}

/* ---------- The editor ---------- */

const RESULT_KIND: Record<string, string> = { string: "Chữ", number: "Số", boolean: "Đúng/Sai", date: "Ngày" };

function FormulaEditor({
  doc,
  onChange,
  properties,
  selfId,
  samples,
}: {
  doc: FormulaDoc;
  onChange: (doc: FormulaDoc) => void;
  properties: FormulaProperty[];
  selfId: string;
  samples: FormulaSample[];
}) {
  const names = useMemo(() => new Map(properties.map((property) => [property.id, property.name])), [properties]);
  const text = formulaToText(doc, (id) => names.get(id) ?? "?");
  const varNames = doc.vars.map((variable) => variable.name).filter(Boolean);

  function setVar(index: number, patch: Partial<FormulaDoc["vars"][number]>) {
    let next: FormulaDoc = { ...doc, vars: doc.vars.map((entry, at) => (at === index ? { ...entry, ...patch } : entry)) };
    const before = doc.vars[index].name;
    const after = patch.name;
    // Renaming a variable renames what reads it, unless that would merge it into another.
    if (after !== undefined && before && after && before !== after && !doc.vars.some((entry) => entry.name === after)) {
      next = {
        ...next,
        vars: next.vars.map((entry, at) => (at > index ? { ...entry, value: renameVariable(entry.value, before, after) } : entry)),
        result: renameVariable(next.result, before, after),
      };
    }
    onChange(next);
  }

  return (
    <div className="flex flex-col gap-5">
      <section>
        <div className="mb-2 flex items-baseline gap-2">
          <h3 className="text-sm font-semibold text-ink">Biến</h3>
          <p className="text-xs text-muted">Đặt tên cho một giá trị để dùng lại bên dưới — như <code>var abc = 123</code>.</p>
        </div>
        <div className="flex flex-col gap-2">
          {doc.vars.map((variable, index) => {
            const bad = variable.name !== "" && !isValidVariableName(variable.name);
            const scope: Scope = { properties, vars: varNames.slice(0, index), selfId };
            return (
              <div key={index} className="flex flex-wrap items-center gap-2 rounded-xl bg-subtle px-2.5 py-2">
                <span className="font-mono text-xs font-semibold text-purple-700">var</span>
                <input
                  value={variable.name}
                  onChange={(event) => setVar(index, { name: event.target.value.replace(/\s/g, "_") })}
                  placeholder="ten_bien"
                  aria-label="Tên biến"
                  aria-invalid={bad}
                  className={`${smallInput} w-32 font-mono ${bad ? "border-red-600" : ""}`}
                />
                <span className="font-mono text-xs text-muted">=</span>
                <SlotView node={variable.value} onChange={(value) => setVar(index, { value })} scope={scope} hint="giá trị" />
                <button
                  type="button"
                  onClick={() => onChange({ ...doc, vars: doc.vars.filter((_, at) => at !== index) })}
                  aria-label={`Xoá biến ${variable.name}`}
                  title="Xoá biến"
                  className="btn btn-ghost btn-sm btn-icon ml-auto size-7 text-muted hover:text-danger"
                >
                  <Icon name="trash" />
                </button>
              </div>
            );
          })}
          <button
            type="button"
            onClick={() => {
              let n = doc.vars.length + 1;
              while (doc.vars.some((entry) => entry.name === `bien${n}`)) n += 1;
              onChange({ ...doc, vars: [...doc.vars, { name: `bien${n}`, value: null }] });
            }}
            className="btn btn-ghost btn-sm self-start"
          >
            <Icon name="plus" /> Thêm biến
          </button>
        </div>
      </section>

      <section>
        <div className="mb-2 flex items-baseline gap-2">
          <h3 className="text-sm font-semibold text-ink">Kết quả</h3>
          <p className="text-xs text-muted">Giá trị cột này hiện trên mỗi item. Bấm ô trống để chọn khối.</p>
        </div>
        <div className="rounded-xl bg-subtle p-3">
          <SlotView
            node={doc.result}
            onChange={(result) => onChange({ ...doc, result })}
            scope={{ properties, vars: varNames, selfId }}
            hint="chọn khối"
          />
        </div>
        <p className="mt-2 font-mono text-[11px] break-all text-faint" title="Công thức ở dạng chữ">
          {text}
        </p>
      </section>

      <FormulaPreview doc={doc} properties={properties} selfId={selfId} samples={samples} />
    </div>
  );
}

/** The formula worked out on a few real items, live, as it is edited. */
function FormulaPreview({
  doc,
  properties,
  selfId,
  samples,
}: {
  doc: FormulaDoc;
  properties: FormulaProperty[];
  selfId: string;
  samples: FormulaSample[];
}) {
  const preview = useMemo(
    () =>
      samples.map((sample) => {
        const { value, error } = evaluateFormula(doc, properties, sample, selfId);
        return { sample, kind: formulaResponse(value).type as string, shown: toText(value), error };
      }),
    [doc, properties, samples, selfId],
  );
  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold text-ink">Thử trên item</h3>
      {preview.length === 0 ? (
        <p className="text-xs text-faint">Gallery chưa có item nào để thử.</p>
      ) : (
        <ul className="divide-y divide-line overflow-hidden rounded-xl ring-1 ring-line">
          {preview.map(({ sample, kind, shown, error }) => (
            <li key={sample.id} className="flex items-center gap-3 px-3 py-2 text-[13px]">
              <span className="w-40 shrink-0 truncate text-muted">{sample.title || "Không tên"}</span>
              {error ? (
                <span className="text-danger">{error}</span>
              ) : (
                <>
                  <span className="min-w-0 flex-1 truncate text-ink">{shown || <span className="text-faint">(trống)</span>}</span>
                  <span className="shrink-0 rounded-full bg-subtle px-2 py-0.5 text-[11px] text-muted">{RESULT_KIND[kind]}</span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * The typed editor: Notion's formula language in a code box, the columns one click away, the
 * functions on a cheat sheet beside it, the problem (with line and column) under it, and the
 * same live preview the blocks have.
 */
function TextFormulaEditor({
  src,
  onChange,
  properties,
  selfId,
  samples,
}: {
  src: string;
  onChange: (src: string) => void;
  properties: FormulaProperty[];
  selfId: string;
  samples: FormulaSample[];
}) {
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const [group, setGroup] = useState(EXPRESSION_FUNCTIONS[0].group);
  const problem = src.trim() ? expressionProblem(src) : null;
  const doc = useMemo(() => typedFormula(src), [src]);
  const columns = properties.filter((property) => property.id !== selfId);

  /** Puts text at the cursor (replacing a selection) and keeps typing after it. */
  function insert(text: string) {
    const area = areaRef.current;
    if (!area) return onChange(src + text);
    const start = area.selectionStart ?? src.length;
    const end = area.selectionEnd ?? src.length;
    onChange(src.slice(0, start) + text + src.slice(end));
    requestAnimationFrame(() => {
      area.focus();
      area.setSelectionRange(start + text.length, start + text.length);
    });
  }

  return (
    <div className="flex flex-col gap-5">
      <section>
        <div className="mb-2 flex items-baseline gap-2">
          <h3 className="text-sm font-semibold text-ink">Công thức</h3>
          <p className="text-xs text-muted">Cú pháp như Notion. Xuống dòng, chú thích /* … */ đều được.</p>
        </div>
        <textarea
          ref={areaRef}
          value={src}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            // Tab indents instead of leaving the box: formulas get long.
            if (event.key === "Tab" && !event.shiftKey) {
              event.preventDefault();
              insert("  ");
            }
          }}
          spellCheck={false}
          rows={Math.min(14, Math.max(4, src.split("\n").length + 1))}
          placeholder={'if(prop("Điểm") >= 8, "Hay", "Thường")'}
          aria-label="Công thức"
          aria-invalid={Boolean(problem)}
          className={`input min-h-28 resize-y font-mono text-[13px] leading-relaxed ${problem ? "border-red-600" : ""}`}
        />
        <p className={`mt-1.5 min-h-4 text-xs ${problem ? "text-danger" : "text-faint"}`}>
          {problem ?? (src.trim() ? "Đọc được ✓" : "Gõ công thức, hoặc bấm một cột / hàm bên dưới để chèn.")}
        </p>
      </section>

      <section className="grid gap-4 md:grid-cols-[1fr_1.3fr]">
        <div>
          <h3 className="mb-1.5 text-xs font-semibold tracking-wide text-faint uppercase">Cột</h3>
          <div className="flex max-h-52 flex-wrap content-start gap-1.5 overflow-y-auto">
            {columns.map((property) => (
              <button
                key={property.id}
                type="button"
                onClick={() => insert(`prop(${JSON.stringify(property.name)})`)}
                className="inline-flex max-w-full items-center rounded-lg bg-sky-100 px-2 py-1 text-xs font-medium text-sky-800 ring-1 ring-line hover:ring-sky-400"
                title={`Chèn prop("${property.name}")`}
              >
                <span className="truncate">{property.name}</span>
              </button>
            ))}
          </div>
        </div>
        <div>
          <div className="mb-1.5 flex flex-wrap gap-1">
            {EXPRESSION_FUNCTIONS.map((entry) => (
              <button
                key={entry.group}
                type="button"
                aria-pressed={group === entry.group}
                onClick={() => setGroup(entry.group)}
                className={`rounded-full px-2.5 py-0.5 text-xs ${
                  group === entry.group ? "bg-ink text-surface" : "bg-subtle text-ink-soft hover:text-ink"
                }`}
              >
                {entry.group}
              </button>
            ))}
          </div>
          <ul className="flex max-h-52 flex-col gap-0.5 overflow-y-auto">
            {EXPRESSION_FUNCTIONS.find((entry) => entry.group === group)?.items.map((item) => (
              <li key={item.name}>
                <button
                  type="button"
                  onClick={() => insert(item.sample)}
                  className="flex w-full flex-col items-start rounded-lg px-2 py-1 text-left hover:bg-subtle"
                  title="Chèn ví dụ này"
                >
                  <span className="font-mono text-xs text-ink">{item.sample}</span>
                  <span className="text-[11px] text-muted">{item.hint}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <FormulaPreview doc={doc} properties={properties} selfId={selfId} samples={samples} />
    </div>
  );
}

/** The formula of one column, in a dialog: edit, preview on real items, save. */
export function FormulaDialog({
  galleryId,
  column,
  properties,
  samples,
  onClose,
}: {
  galleryId: string;
  column: { id: string; name: string; config: Record<string, unknown> };
  properties: FormulaProperty[];
  samples: FormulaSample[];
  onClose: () => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const saved = useMemo(() => formulaOf(column.config), [column.config]);
  const frozenExpression = !saved && typeof column.config.expression === "string" ? column.config.expression : "";
  // A formula brought over from Notion opens typed, in its own words with the column names in.
  const names = useMemo(() => new Map(properties.map((property) => [property.id, property.name])), [properties]);
  const [doc, setDoc] = useState<FormulaDoc>(() =>
    saved ?? (frozenExpression ? typedFormula(readableNotionExpression(frozenExpression, (id) => names.get(id))) : typedFormula("")),
  );
  // Typed unless the saved formula was built from blocks: typing is what most formulas want.
  const [mode, setMode] = useState<"text" | "blocks">(() =>
    saved && typedSource(saved) === null && (saved.vars.length > 0 || saved.result !== null) ? "blocks" : "text",
  );
  const baseline = saved ?? (frozenExpression ? null : typedFormula(""));
  const dirty = JSON.stringify(doc) !== JSON.stringify(baseline);
  const problem = formulaProblem(doc);
  const typed = typedSource(doc);

  /**
   * Blocks → typed writes the blocks out as text, which may need touching up (loops read as
   * `.map(x => …)`); typed → blocks keeps the text whole, as one "Công thức gõ" block.
   */
  async function switchMode(next: "text" | "blocks") {
    if (next === mode) return;
    if (next === "text" && typed === null) {
      const hasBlocks = doc.vars.length > 0 || doc.result !== null;
      if (
        hasBlocks &&
        !(await confirmDialog({
          title: "Chuyển công thức khối sang dạng gõ?",
          body: "Hallery viết nó ra thành chữ — vòng lặp và biến có thể cần sửa lại.",
          confirm: "Chuyển sang gõ",
        }))
      ) {
        return;
      }
      setDoc(typedFormula(hasBlocks ? formulaToText(doc, (id) => names.get(id) ?? "?") : ""));
    }
    if (next === "blocks" && typed !== null && typed.trim() === "") setDoc(emptyFormula());
    setMode(next);
  }

  const requestClose = async () => {
    if (dirty && !(await confirmDiscard("Những gì vừa sửa trong công thức này sẽ mất."))) return;
    onClose();
  };
  const closeRef = useRef(requestClose);
  useEffect(() => {
    closeRef.current = requestClose;
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // An open block menu answers Escape for itself.
      if (event.key !== "Escape" || document.querySelector("[data-block-menu]")) return;
      event.stopPropagation();
      closeRef.current();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  function save() {
    startTransition(async () => {
      try {
        const result = await saveFormula(galleryId, column.id, doc);
        if (result.error) {
          toast(result.error, "error");
          return;
        }
        toast(`Đã lưu công thức “${column.name}”.`);
        router.refresh();
        onClose();
      } catch {
        toast("Không lưu được công thức. Thử lại sau giây lát.", "error");
      }
    });
  }

  return createPortal(
    <div
      role="presentation"
      className="fixed inset-0 z-[60] flex animate-fade-in items-start justify-center overflow-y-auto bg-scrim p-2 backdrop-blur-sm sm:p-8"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Công thức ${column.name}`}
        className="my-auto w-full max-w-3xl animate-rise-in rounded-[1.75rem] bg-surface p-5 shadow-pop ring-1 ring-line sm:p-6"
      >
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Icon name="function" className="size-4 text-brand" />
          <h2 className="text-base font-semibold text-ink">Công thức</h2>
          <span className="min-w-0 truncate text-sm text-muted">{column.name}</span>
          <div role="tablist" aria-label="Cách viết công thức" className="segmented ml-auto">
            <button type="button" role="tab" aria-selected={mode === "text"} onClick={() => switchMode("text")}>
              Gõ như Notion
            </button>
            <button type="button" role="tab" aria-selected={mode === "blocks"} onClick={() => switchMode("blocks")}>
              Ghép khối
            </button>
          </div>
          <button type="button" aria-label="Đóng" onClick={requestClose} className="btn btn-ghost btn-sm btn-icon">
            <Icon name="x" />
          </button>
        </div>

        {frozenExpression && (
          <div className="notice mb-4 text-[13px]">
            Công thức này đến từ Notion và đang giữ nguyên giá trị lúc chuyển. Hallery đã điền sẵn nó ở dạng gõ — lưu lại để cột
            được tính lại cho mọi item (kiểm tra phần Thử trên item trước).
          </div>
        )}

        {mode === "text" && typed !== null ? (
          <TextFormulaEditor
            src={typed}
            onChange={(src) => setDoc(typedFormula(src))}
            properties={properties}
            selfId={column.id}
            samples={samples}
          />
        ) : (
          <FormulaEditor doc={doc} onChange={setDoc} properties={properties} selfId={column.id} samples={samples} />
        )}

        <div className="mt-6 flex flex-wrap items-center justify-end gap-2">
          {problem && <span className="mr-auto text-xs text-danger">{problem}</span>}
          <button type="button" onClick={requestClose} className="btn btn-ghost">
            Huỷ
          </button>
          <button type="button" onClick={save} disabled={pending || !!problem || !dirty} className="btn btn-primary">
            {pending ? "Đang lưu…" : "Lưu công thức"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
