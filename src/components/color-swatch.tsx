import { colorFill, colorLabel, colorTint, type ColorValue } from "@/lib/color-value";

/**
 * A colour value as a little glass bead: one colour, a mix sliced into equal parts, or the
 * rainbow. Server-safe — no state — so cards, tables and pickers all draw the same circle.
 */
export function ColorSwatch({
  value,
  size = 16,
  className = "",
  title,
}: {
  value: ColorValue;
  size?: number;
  className?: string;
  /** Defaults to the colour's name. */
  title?: string | null;
}) {
  const label = title === undefined ? colorLabel(value) : title;
  return (
    <span
      role={label ? "img" : undefined}
      aria-label={label || undefined}
      aria-hidden={label ? undefined : true}
      title={label || undefined}
      className={`inline-block shrink-0 rounded-full align-middle ${className}`}
      style={{
        width: size,
        height: size,
        background: colorFill(value),
        boxShadow: "inset 0 0 0 1px rgba(0,0,0,0.08), 0 1px 2px rgba(0,0,0,0.08)",
      }}
    />
  );
}

/** A coloured pill: the bead and the name on a faint tint of the same colour. */
export function ColorChip({ value, children, className = "" }: { value: ColorValue | null; children: React.ReactNode; className?: string }) {
  const tint = colorTint(value);
  return (
    <span
      className={`inline-flex max-w-full items-center gap-1.5 rounded-full border py-0.5 pr-2.5 pl-1 align-middle text-xs font-medium text-ink ${
        tint ? "" : "border-line bg-subtle pl-2.5"
      } ${className}`}
      style={tint ?? undefined}
    >
      {value && <ColorSwatch value={value} size={14} title={null} />}
      <span className="truncate">{children}</span>
    </span>
  );
}
