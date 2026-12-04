import { ARRANGEMENTS, type ArrangementId } from "@/lib/card-layout";

/**
 * Diagrams for the layout pickers: a soft frame, cells that fill it, the accent colour when
 * chosen. The cover reads solid where a content box reads outlined, so the two stay apart at
 * this size. Drawn in theme tokens, so they follow the accent and dark mode.
 */

const FRAME = "shrink-0 rounded-sm bg-subtle p-1 ring-1 ring-line";

const cover = (selected: boolean) => `rounded-[2px] ${selected ? "bg-brand/70" : "bg-faint/45"}`;
const cell = (selected: boolean) =>
  `rounded-[2px] border ${selected ? "border-brand/60 bg-brand-soft" : "border-line-strong bg-surface"}`;

export function ArrangementGlyph({ id, selected }: { id: ArrangementId; selected: boolean }) {
  const spec = ARRANGEMENTS[id];
  const box = `flex h-10 w-14 gap-1 ${FRAME}`;

  if (id === "cover-only") {
    return (
      <span aria-hidden className={box}>
        <span className={`${cover(selected)} flex-1`} />
      </span>
    );
  }

  if (spec.cover === "none") {
    return (
      <span aria-hidden className={box}>
        <span className={`${cell(selected)} flex-1`} />
      </span>
    );
  }

  if (spec.cover === "left" || spec.cover === "right") {
    const image = <span className={`${cover(selected)} w-1/3`} />;
    const text = <span className={`${cell(selected)} flex-1`} />;
    const row = (
      <span className="flex flex-1 gap-1">
        {spec.cover === "left" ? image : text}
        {spec.cover === "left" ? text : image}
      </span>
    );
    return spec.regions.length === 2 ? (
      <span aria-hidden className={`${box} flex-col`}>
        {row}
        <span className={`${cell(selected)} h-2.5`} />
      </span>
    ) : (
      <span aria-hidden className={box}>
        {row}
      </span>
    );
  }

  return (
    <span aria-hidden className={`${box} flex-col`}>
      <span className={`${cover(selected)} h-4`} />
      <span className={`${cell(selected)} flex-1`} />
    </span>
  );
}

/** A cols × rows grid, used for both layer-1 frames and layer-2 subdivision. */
export function GridGlyph({ cols, rows, selected }: { cols: number; rows: number; selected: boolean }) {
  return (
    <span
      aria-hidden
      className={`grid h-5 w-6 gap-[2px] ${FRAME}`}
      style={{
        gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
        gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
      }}
    >
      {Array.from({ length: cols * rows }, (_, index) => (
        <span key={index} className={cell(selected)} />
      ))}
    </span>
  );
}

/** Cover frame at its true proportion. */
export function RatioGlyph({
  ratio,
  selected,
  round,
  small = false,
}: {
  ratio: string;
  selected: boolean;
  /** Draw the frame's fill as a circle, for the round member of the symmetric family. */
  round?: boolean;
  /** The compact size the inline shape picker uses. */
  small?: boolean;
}) {
  return (
    <span aria-hidden className={`flex items-center justify-center ${small ? "h-7 w-9" : "h-10 w-14"} ${FRAME}`}>
      <span
        className={`max-h-full max-w-full ${cover(selected)} ${round ? "!rounded-full" : ""}`}
        style={{ aspectRatio: ratio.replace(":", " / "), height: "100%" }}
      />
    </span>
  );
}
