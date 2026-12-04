"use client";

import { ColorPicker } from "@/components/color-picker";
import {
  DEFAULT_MODE_LABELS,
  defaultModesFor,
  type DefaultMode,
  type FormFieldConfig,
} from "@/lib/create-form";
import { typeWord } from "@/lib/type-words";

/**
 * Entry behaviour for the field selected on the form canvas.
 *
 * The form has nothing to format — it draws inputs, not values — so this panel replaces the
 * display config with the two things an input needs: whether it must be filled, and what it
 * starts out holding.
 */
export function FormFieldPanel({
  propertyName,
  propertyType,
  config,
  onChange,
}: {
  propertyName: string | null;
  propertyType: string | null;
  config: FormFieldConfig;
  onChange: (next: FormFieldConfig) => void;
}) {
  if (!propertyName || !propertyType) {
    return (
      <div className="rounded-3xl bg-surface p-5 ring-1 ring-line">
        <p className="mb-2 text-[11px] font-medium tracking-wide text-muted uppercase">Field trong form</p>
        <p className="text-xs text-faint">Chọn một field trên form để chỉnh cách nhập.</p>
      </div>
    );
  }

  const modes = defaultModesFor(propertyType);
  const mode: DefaultMode = config.defaultMode ?? "none";

  return (
    <div className="flex flex-col gap-4 rounded-3xl bg-surface p-5 ring-1 ring-line">
      <div>
        <p className="mb-1 text-[11px] font-medium tracking-wide text-muted uppercase">Field trong form</p>
        <p className="truncate text-sm font-medium text-ink">{propertyName}</p>
        <span className="text-[11px] text-faint">{typeWord(propertyType)}</span>
      </div>

      <label className="flex items-start gap-2 text-xs text-ink-soft">
        <input
          type="checkbox"
          checked={config.required === true}
          onChange={(event) => onChange({ ...config, required: event.target.checked })}
          className="mt-0.5 size-3.5 accent-brand"
        />
        <span>
          Bắt buộc nhập
          <span className="mt-0.5 block text-[11px] text-muted">
            Notion không có khái niệm này — Hallery tự chặn lúc gửi.
          </span>
        </span>
      </label>

      <div>
        <p className="mb-1.5 text-[11px] font-medium tracking-wide text-muted uppercase">Giá trị mặc định</p>
        <div className="flex flex-col gap-1">
          {modes.map((option) => (
            <label
              key={option}
              className={`flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-xs ring-1 transition-colors ${
                mode === option ? "bg-brand-soft text-brand-ink ring-brand" : "text-ink-soft ring-line hover:ring-line-strong"
              }`}
            >
              <input
                type="radio"
                name="defaultMode"
                checked={mode === option}
                onChange={() => onChange({ ...config, defaultMode: option })}
                className="accent-brand"
              />
              {DEFAULT_MODE_LABELS[option]}
            </label>
          ))}
        </div>
      </div>

      {mode === "static" &&
        (propertyType === "color" ? (
          <div className="flex flex-col gap-1 text-xs text-ink-soft">
            Màu
            <ColorPicker
              label="Màu mặc định"
              initial={config.defaultValue ?? ""}
              size="sm"
              onChange={(text) => onChange({ ...config, defaultValue: text })}
            />
          </div>
        ) : (
          <label className="flex flex-col gap-1 text-xs text-ink-soft">
            Giá trị
            <input
              type={propertyType === "date" ? "date" : propertyType === "number" ? "number" : "text"}
              value={config.defaultValue ?? ""}
              onChange={(event) => onChange({ ...config, defaultValue: event.target.value })}
              className="input input-sm text-xs"
            />
            {(propertyType === "select" || propertyType === "status" || propertyType === "multi_select") && (
              <span className="text-[11px] text-muted">Gõ đúng tên option. Nhiều giá trị thì ngăn bằng dấu phẩy.</span>
            )}
          </label>
        ))}
    </div>
  );
}
