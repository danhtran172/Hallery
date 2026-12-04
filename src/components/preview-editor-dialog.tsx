"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  createImageSet,
  deleteImageSet,
  renameImageSet,
  savePreviewConfig,
} from "@/app/galleries/[galleryId]/preview-actions";
import { Icon } from "@/components/icons";
import { ModalFrame } from "@/components/modal-frame";
import { confirmDialog, confirmDiscard } from "@/components/confirm-dialog";
import { toast } from "@/components/toaster";
import { MAX_SET_IMAGES, type CardPreviewConfig, type ImageSetDef } from "@/lib/card-preview";

export type PreviewEditorData = {
  config: CardPreviewConfig;
  properties: { id: string; name: string; type: string }[];
  imageSets: ImageSetDef[];
};

/** An on/off switch, the shape every toggle of this dialog and the Tuỳ chỉnh menu shares. */
export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
        checked ? "bg-brand" : "bg-line-strong"
      }`}
    >
      <span
        className={`inline-block size-4 rounded-full bg-white shadow transition-transform ${checked ? "translate-x-[18px]" : "translate-x-0.5"}`}
      />
    </button>
  );
}

/**
 * Picks what a view's hover preview holds — the title, the cover, properties in an order,
 * and the gallery's image properties — and manages those image properties. The preview is
 * saved with "Lưu"; an image property is created, renamed or removed on the spot, since
 * it is the gallery's data rather than this view's look.
 */
export function PreviewEditorDialog({
  galleryId,
  viewId,
  data,
  onClose,
}: {
  galleryId: string;
  viewId: string;
  data: PreviewEditorData;
  onClose: () => void;
}) {
  const router = useRouter();
  const [config, setConfig] = useState<CardPreviewConfig>(data.config);
  const [sets, setSets] = useState<ImageSetDef[]>(data.imageSets);
  const [dirty, setDirty] = useState(false);
  const [saving, startSave] = useTransition();
  const [working, startWork] = useTransition();

  const update = (next: Partial<CardPreviewConfig>) => {
    setConfig((current) => ({ ...current, ...next }));
    setDirty(true);
  };

  const names = new Map<string, { name: string; images: boolean }>([
    ...data.properties.map((property) => [property.id, { name: property.name, images: false }] as const),
    ...sets.map((set) => [set.id, { name: set.name, images: true }] as const),
  ]);
  const shown = config.fields.filter((field) => names.has(field.id));
  const shownIds = new Set(shown.map((field) => field.id));
  const available = [
    ...data.properties.filter((property) => !shownIds.has(property.id)).map((property) => ({ id: property.id, name: property.name, images: false })),
    ...sets.filter((set) => !shownIds.has(set.id)).map((set) => ({ id: set.id, name: set.name, images: true })),
  ];

  function move(index: number, step: -1 | 1) {
    const next = [...shown];
    const to = index + step;
    if (to < 0 || to >= next.length) return;
    [next[index], next[to]] = [next[to], next[index]];
    update({ fields: next });
  }

  function save() {
    startSave(async () => {
      try {
        const result = await savePreviewConfig(galleryId, viewId, { ...config, fields: shown });
        if (result.error) {
          toast(result.error, "error");
          return;
        }
        toast(config.enabled ? "Đã lưu preview." : "Đã lưu — preview đang tắt.");
        onClose();
        router.refresh();
      } catch {
        toast("Không lưu được preview. Thử lại sau giây lát.", "error");
      }
    });
  }

  function addSet() {
    startWork(async () => {
      const result = await createImageSet(galleryId, "").catch(() => ({ error: "Không tạo được prop. Thử lại sau." }));
      if (result.error !== null) {
        toast(result.error, "error");
        return;
      }
      setSets((current) => [...current, result.set]);
      setConfig((current) => ({ ...current, fields: [...current.fields, { id: result.set.id, showLabel: true }] }));
      setDirty(true);
      router.refresh();
    });
  }

  function rename(set: ImageSetDef, name: string) {
    if (!name.trim() || name.trim() === set.name) return;
    setSets((current) => current.map((entry) => (entry.id === set.id ? { ...entry, name: name.trim() } : entry)));
    startWork(async () => {
      const result = await renameImageSet(galleryId, set.id, name).catch(() => ({ error: "Không đổi được tên." }));
      if (result.error) toast(result.error, "error");
      else router.refresh();
    });
  }

  async function remove(set: ImageSetDef) {
    const sure = await confirmDialog({
      title: `Xoá prop “${set.name}”?`,
      body: "Toàn bộ ảnh của nó ở mọi item cũng bị xoá. Không hoàn tác được.",
      confirm: "Xoá prop và ảnh",
      danger: true,
    });
    if (!sure) return;
    startWork(async () => {
      const result = await deleteImageSet(galleryId, set.id).catch(() => ({ error: "Không xoá được prop." }));
      if (result.error) {
        toast(result.error, "error");
        return;
      }
      setSets((current) => current.filter((entry) => entry.id !== set.id));
      setConfig((current) => ({ ...current, fields: current.fields.filter((field) => field.id !== set.id) }));
      toast(`Đã xoá prop “${set.name}”.`);
      router.refresh();
    });
  }

  const close = async () => {
    if (saving) return;
    if (dirty && !(await confirmDiscard("Những gì vừa chỉnh cho preview sẽ mất."))) return;
    onClose();
  };

  return (
    <ModalFrame
      title="Preview khi hover"
      subtitle="Rê chuột lên một card chừng nửa giây để xem nhanh những gì chọn ở đây. Áp dụng cho view này."
      onClose={close}
      width="max-w-xl"
    >
      <div className="flex flex-col gap-5 text-sm">
        <label className="flex items-center justify-between gap-3 rounded-2xl bg-subtle px-4 py-3">
          <span>
            <span className="block font-medium text-ink">Bật preview</span>
            <span className="block text-xs text-muted">Chỉ với chuột — điện thoại không có hover, chạm vẫn mở item.</span>
          </span>
          <Switch checked={config.enabled} onChange={(enabled) => update({ enabled })} label="Bật preview" />
        </label>

        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-medium text-faint">Hiện trên preview</h3>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            <label className="flex items-center gap-2 text-ink-soft">
              <input type="checkbox" checked={config.title} onChange={(event) => update({ title: event.target.checked })} className="size-4 accent-brand" />
              Tiêu đề
            </label>
            <label className="flex items-center gap-2 text-ink-soft">
              <input type="checkbox" checked={config.cover} onChange={(event) => update({ cover: event.target.checked })} className="size-4 accent-brand" />
              Ảnh bìa
            </label>
          </div>

          {shown.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-line px-4 py-3 text-xs text-muted">Chưa chọn property nào — thêm từ danh sách bên dưới.</p>
          ) : (
            <ol className="overflow-hidden rounded-2xl ring-1 ring-line">
              {shown.map((field, index) => {
                const entry = names.get(field.id)!;
                return (
                  <li key={field.id} className="flex items-center gap-2 border-t border-line bg-surface px-3 py-2 first:border-t-0">
                    <Icon name={entry.images ? "image" : "layers"} className="size-4 shrink-0 text-faint" />
                    <span className="min-w-0 flex-1 truncate text-ink">{entry.name}</span>
                    <label className="flex items-center gap-1.5 text-xs text-muted" title="Hiện tên property bên cạnh giá trị">
                      <input
                        type="checkbox"
                        checked={field.showLabel}
                        onChange={(event) =>
                          update({ fields: shown.map((item) => (item.id === field.id ? { ...item, showLabel: event.target.checked } : item)) })
                        }
                        className="accent-brand"
                      />
                      Tên
                    </label>
                    <button type="button" onClick={() => move(index, -1)} disabled={index === 0} aria-label={`Đưa ${entry.name} lên`} className="btn btn-ghost btn-sm px-1.5">
                      <Icon name="arrow-up" />
                    </button>
                    <button
                      type="button"
                      onClick={() => move(index, 1)}
                      disabled={index === shown.length - 1}
                      aria-label={`Đưa ${entry.name} xuống`}
                      className="btn btn-ghost btn-sm px-1.5"
                    >
                      <Icon name="arrow-down" />
                    </button>
                    <button
                      type="button"
                      onClick={() => update({ fields: shown.filter((item) => item.id !== field.id) })}
                      aria-label={`Bỏ ${entry.name} khỏi preview`}
                      className="btn btn-ghost btn-sm px-1.5"
                    >
                      <Icon name="x" />
                    </button>
                  </li>
                );
              })}
            </ol>
          )}

          {available.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {available.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => update({ fields: [...shown, { id: entry.id, showLabel: true }] })}
                  className="inline-flex items-center gap-1 rounded-full bg-subtle px-2.5 py-1 text-xs text-ink-soft ring-1 ring-line hover:text-ink hover:ring-line-strong"
                >
                  <Icon name="plus" className="size-3" />
                  {entry.name}
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-medium text-faint">Prop ảnh preview</h3>
          <p className="text-xs text-muted">
            Mỗi item giữ tối đa {MAX_SET_IMAGES} ảnh, hiện theo khung 3 × 2. Thêm ảnh trong Card Detail → Sửa: chọn khung ảnh rồi
            dán (Ctrl+V) ảnh hoặc link. Ảnh lưu trên Hallery, Notion không thấy.
          </p>
          {sets.map((set) => (
            <div key={set.id} className="flex items-center gap-2">
              <Icon name="image" className="size-4 shrink-0 text-faint" />
              <input
                defaultValue={set.name}
                aria-label="Tên prop ảnh"
                maxLength={60}
                onBlur={(event) => rename(set, event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.currentTarget.blur();
                }}
                className="input input-sm min-w-0 flex-1"
              />
              <button type="button" onClick={() => remove(set)} disabled={working} aria-label={`Xoá prop ${set.name}`} className="btn btn-ghost btn-sm text-danger">
                <Icon name="trash" />
              </button>
            </div>
          ))}
          <button type="button" onClick={addSet} disabled={working} className="btn btn-secondary btn-sm self-start">
            <Icon name="plus" />
            {working ? "Đang xử lý…" : "Thêm prop ảnh preview"}
          </button>
        </section>

        <div className="flex gap-2 border-t border-line pt-4">
          <button type="button" onClick={save} disabled={saving} className="btn btn-primary">
            <Icon name="check" />
            {saving ? "Đang lưu…" : "Lưu"}
          </button>
          <button type="button" onClick={close} disabled={saving} className="btn btn-secondary">
            Huỷ
          </button>
        </div>
      </div>
    </ModalFrame>
  );
}

