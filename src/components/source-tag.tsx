/**
 * Marks a gallery that reads a Notion database, so it is never mistaken for one whose data
 * lives in Hallery. Native galleries carry no tag: Hallery is the default home.
 */
export function SourceTag({ source, className = "" }: { source: string; className?: string }) {
  if (source !== "notion") return null;
  return (
    <span
      title="Dữ liệu đọc từ Notion"
      className={`inline-flex h-[18px] shrink-0 items-center rounded-md bg-subtle px-1.5 text-[10px] font-semibold tracking-wide text-muted ring-1 ring-line ${className}`}
    >
      Notion
    </span>
  );
}
