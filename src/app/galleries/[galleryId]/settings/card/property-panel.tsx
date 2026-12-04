"use client";

import type { DisplayConfig } from "@/lib/display-config";
import { configTypeOf, isConfigStranded } from "@/lib/property-kind";
import { TITLE_FIELD_ID } from "@/lib/card-layout";
import { AFFIX_TYPES, KIND_OPTIONS, allowsAffix } from "@/lib/display-kinds";
import { typeWord } from "@/lib/type-words";

export type PanelProperty = {
  notionPropertyId: string;
  notionPropertyName: string;
  notionPropertyType: string;
  resolvedType: string | null;
  displayConfig: string;
};

/**
 * Config for whichever property is selected on the canvas. Edits land on the view being
 * arranged, not on both: the gallery card and the Card Detail format independently, so a
 * score can be stars on a thumbnail and a plain number on the page.
 */
export function PropertyPanel({
  property,
  config,
  showLabel,
  onToggleLabel,
  onChange,
  isTitle,
  onConfigureButton,
}: {
  property: PanelProperty | null;
  /** What the open view currently draws this property with, unsaved edits included. */
  config: DisplayConfig;
  showLabel: boolean;
  onToggleLabel: () => void;
  onChange: (propertyId: string, config: DisplayConfig) => void;
  isTitle: boolean;
  /** For a button: opens the popup where its look, confirmation and steps are set. */
  onConfigureButton?: () => void;
}) {
  if (isTitle) {
    return (
      <Frame title="Tiêu đề">
        <p className="text-xs text-muted">
          Tiêu đề của trang Notion. Luôn in đậm, không có tuỳ chỉnh hiển thị riêng — kéo nó ra khỏi card nếu
          không muốn hiện.
        </p>
      </Frame>
    );
  }

  if (!property) {
    return (
      <Frame title="Cấu hình property">
        <p className="text-xs text-faint">Chọn một property trên card để chỉnh cách nó hiển thị.</p>
      </Frame>
    );
  }

  const configType = configTypeOf(property.notionPropertyType, property.resolvedType);
  const kinds = KIND_OPTIONS[configType] ?? [];
  const allowAffix = allowsAffix(configType, config.kind);
  const stranded = isConfigStranded(configType, property.displayConfig);

  // Every edit reaches the preview at once. Nothing is written until Lưu bố cục, so there is
  // no half-typed state to protect against.
  const update = (patch: Partial<DisplayConfig>) => onChange(property.notionPropertyId, { ...config, ...patch });

  return (
    <Frame title="Cấu hình property">
      <div className="mb-3">
        <p className="truncate text-sm font-medium text-ink">{property.notionPropertyName}</p>
        <p className="text-[11px] text-faint">{typeWord(property.notionPropertyType, property.resolvedType)}</p>
      </div>

      <Section label="Tên hiển thị">
        <label className="mb-2 flex items-center gap-2 text-xs text-ink-soft">
          <input type="checkbox" checked={showLabel} onChange={onToggleLabel} className="size-3.5 accent-brand" />
          Hiện tên trên card
        </label>
        <input
          type="text"
          value={config.nameOverride ?? ""}
          onChange={(event) => update({ nameOverride: event.target.value })}
          placeholder={property.notionPropertyName}
          className="input input-sm text-xs"
        />
        <p className="mt-1 text-[11px] text-faint">
          Chỉ đổi trong Hallery — tên trong Notion giữ nguyên. Để trống để dùng tên gốc.
        </p>
      </Section>

      {stranded && (
        <p className="notice mb-4 text-xs">
          Kiểu đầu ra đã đổi thành <b>{property.resolvedType}</b>, nên kiểu hiển thị cũ không còn dùng được. Chọn lại
          bên dưới rồi lưu.
        </p>
      )}
      {configType === "unknown" && (
        <p className="mb-4 text-xs text-faint">
          Chưa xác định được kiểu đầu ra của công thức. Mở Gallery một lần (cần ít nhất một item) rồi quay lại đây.
        </p>
      )}
      {onConfigureButton && (
        <Section label="Nút bấm">
          <p className="mb-2 text-xs text-ink-soft">
            Chữ, biểu tượng, màu, hộp hỏi lại và các bước của nút được đặt một lần, dùng chung cho mọi view.
          </p>
          <button type="button" onClick={onConfigureButton} className="btn btn-secondary btn-sm">
            Cấu hình nút
          </button>
        </Section>
      )}
      {!onConfigureButton && kinds.length === 0 && !AFFIX_TYPES.has(configType) && configType !== "unknown" && (
        <p className="mb-4 text-xs text-faint">Kiểu này hiển thị theo mặc định — không có tuỳ chỉnh định dạng riêng.</p>
      )}

      {kinds.length > 0 && (
        <Section label="Kiểu hiển thị">
          <div className="flex flex-col gap-1">
            {kinds.map((option) => (
              <label
                key={option.value}
                className={`flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-xs ring-1 transition-colors ${
                  (config.kind ?? kinds[0].value) === option.value
                    ? "bg-brand-soft text-brand-ink ring-brand"
                    : "text-ink-soft ring-line hover:ring-line-strong"
                }`}
              >
                <input
                  type="radio"
                  name="kind"
                  checked={(config.kind ?? kinds[0].value) === option.value}
                  onChange={() => update({ kind: option.value })}
                  className="accent-brand"
                />
                {option.label}
              </label>
            ))}
          </div>
          {config.kind === "rate" && (
            <input
              type="number"
              min={1}
              max={10}
              value={config.max ?? 5}
              onChange={(event) => update({ max: Number(event.target.value) || 5 })}
              className="input input-sm mt-2 w-20 text-xs"
            />
          )}
          {config.kind === "button" && (
            <input
              type="text"
              value={config.label ?? ""}
              onChange={(event) => update({ label: event.target.value })}
              placeholder="Chữ trên nút"
              className="input input-sm mt-2 text-xs"
            />
          )}
        </Section>
      )}

      {allowAffix && (
        <Section label="Chữ kèm theo">
          <div className="flex gap-2">
            <input
              type="text"
              value={config.prefix ?? ""}
              onChange={(event) => update({ prefix: event.target.value })}
              placeholder="Trước"
              className="input input-sm min-w-0 flex-1 text-xs"
            />
            <input
              type="text"
              value={config.suffix ?? ""}
              onChange={(event) => update({ suffix: event.target.value })}
              placeholder="Sau"
              className="input input-sm min-w-0 flex-1 text-xs"
            />
          </div>
        </Section>
      )}

      <div className="mt-4 border-t border-line pt-3">
        <p className="text-[11px] text-faint">
          Đổi ngay trên preview. Áp dụng cho mọi view của Gallery. Card và Card Detail định dạng riêng — chỉnh ở tab
          nào thì tab đó đổi. Ghi xuống khi bấm Lưu bố cục.
        </p>
      </div>
    </Frame>
  );
}

function Frame({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <aside className="flex h-full w-full flex-col overflow-y-auto rounded-3xl border border-line bg-surface p-5">
      <h2 className="mb-3 text-[11px] font-medium uppercase tracking-wide text-muted">{title}</h2>
      {children}
    </aside>
  );
}

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="mb-4">
      <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-faint">{label}</p>
      {children}
    </div>
  );
}

export { TITLE_FIELD_ID };
