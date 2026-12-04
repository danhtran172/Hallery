"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { addItemImage, moveItemImage, removeItemImage } from "@/app/galleries/[galleryId]/preview-actions";
import { Icon } from "@/components/icons";
import { confirmDialog } from "@/components/confirm-dialog";
import { MAX_SET_IMAGES, type ItemImageView } from "@/lib/card-preview";

export type ImageSetData = { id: string; name: string; images: ItemImageView[] };

const isImageUrl = (text: string) => /^https?:\/\/\S+$/i.test(text.trim());

/** The gallery's image properties on one item, under its Card Detail. */
export function ItemImageSets({
  galleryId,
  pageId,
  sets,
  editing,
}: {
  galleryId: string;
  pageId: string;
  sets: ImageSetData[];
  editing: boolean;
}) {
  if (sets.length === 0) return null;
  return (
    <div className="flex flex-col gap-4">
      {sets.map((set) => (
        <ImageSetBlock key={set.id} galleryId={galleryId} pageId={pageId} set={set} editing={editing} />
      ))}
    </div>
  );
}

type Pick = { file: File } | { url: string };

/**
 * One image property: up to six pictures in a 3 × 2 frame, folding away to its title bar.
 * While editing, a click selects the frame, and then Ctrl+V pastes an image or an image link
 * straight in — as do dropping files and the add tile. Pictures are saved the moment they
 * land, apart from "Lưu thay đổi": they are Hallery's, and Notion is never asked.
 */
function ImageSetBlock({
  galleryId,
  pageId,
  set,
  editing,
}: {
  galleryId: string;
  pageId: string;
  set: ImageSetData;
  editing: boolean;
}) {
  const router = useRouter();
  const [images, setImages] = useState(set.images);
  const [lastProps, setLastProps] = useState(set.images);
  if (lastProps !== set.images) {
    setLastProps(set.images);
    setImages(set.images);
  }
  const [collapsed, setCollapsed] = useState(false);
  const [queued, setQueued] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const [link, setLink] = useState("");
  const [over, setOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  // Uploads run one after another, so a burst of pastes lands in the order it was made and
  // the six-picture limit is counted against what is really stored.
  const chain = useRef<Promise<void>>(Promise.resolve());
  const room = MAX_SET_IMAGES - images.length - queued;

  function enqueue(picks: Pick[]) {
    if (picks.length === 0) return;
    setError(null);
    const accepted = picks.slice(0, Math.max(0, room));
    if (accepted.length < picks.length) setError(`Tối đa ${MAX_SET_IMAGES} ảnh — bỏ qua ${picks.length - accepted.length} ảnh dư.`);
    if (accepted.length === 0) return;
    setCollapsed(false);
    setQueued((count) => count + accepted.length);
    for (const pick of accepted) {
      chain.current = chain.current.then(async () => {
        const data = new FormData();
        if ("file" in pick) data.set("file", pick.file);
        else data.set("url", pick.url);
        try {
          const result = await addItemImage(galleryId, pageId, set.id, data);
          if (result.images.length || !result.error) setImages(result.images);
          if (result.error) setError(result.error);
        } catch {
          setError("Không thêm được ảnh. Thử lại sau giây lát.");
        } finally {
          setQueued((count) => count - 1);
        }
      });
    }
    chain.current = chain.current.then(() => router.refresh());
  }

  function acceptFiles(files: FileList | File[] | null | undefined) {
    const list = [...(files ?? [])];
    const pictures = list.filter((file) => file.type.startsWith("image/"));
    if (list.length && !pictures.length) setError("Chỉ nhận file ảnh.");
    enqueue(pictures.map((file) => ({ file })));
  }

  function acceptLink(text: string) {
    if (!isImageUrl(text)) {
      setError("Link ảnh phải bắt đầu bằng http:// hoặc https://");
      return;
    }
    setLink("");
    setMenu(false);
    enqueue([{ url: text.trim() }]);
  }

  function change(run: () => Promise<{ error: string | null; images: ItemImageView[] }>) {
    setError(null);
    run()
      .then((result) => {
        if (result.error) setError(result.error);
        else setImages(result.images);
        router.refresh();
      })
      .catch(() => setError("Không lưu được thay đổi. Thử lại sau giây lát."));
  }

  const count = `${images.length}/${MAX_SET_IMAGES}`;

  return (
    <section
      tabIndex={editing ? 0 : undefined}
      aria-label={editing ? `${set.name}: chọn rồi Ctrl+V để dán ảnh hoặc link ảnh` : set.name}
      onPaste={
        editing
          ? (event) => {
              // Ours, not the cover picker's: it listens on the whole document for pastes.
              const files = [...event.clipboardData.items]
                .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
                .map((item) => item.getAsFile())
                .filter((file): file is File => Boolean(file));
              const text = event.clipboardData.getData("text/plain");
              // A link pasted into the link box belongs to the box.
              if (files.length === 0 && (!isImageUrl(text) || event.target instanceof HTMLInputElement)) return;
              event.preventDefault();
              event.stopPropagation();
              if (files.length) acceptFiles(files);
              else acceptLink(text);
            }
          : undefined
      }
      onDragOver={
        editing
          ? (event) => {
              event.preventDefault();
              setOver(true);
            }
          : undefined
      }
      onDragLeave={editing ? () => setOver(false) : undefined}
      onDrop={
        editing
          ? (event) => {
              event.preventDefault();
              event.stopPropagation();
              setOver(false);
              if (event.dataTransfer.files?.length) acceptFiles(event.dataTransfer.files);
              else {
                const text = event.dataTransfer.getData("text/uri-list") || event.dataTransfer.getData("text/plain");
                if (text) acceptLink(text.split("\n")[0]);
              }
            }
          : undefined
      }
      className={`group/set overflow-hidden rounded-2xl bg-surface ring-1 outline-none ${
        over ? "ring-2 ring-brand" : editing ? "ring-line focus-within:ring-2 focus-within:ring-brand/60 focus:ring-2 focus:ring-brand" : "ring-line"
      }`}
    >
      <div className="flex items-center gap-2 px-4 py-2.5">
        <button
          type="button"
          onClick={() => setCollapsed((value) => !value)}
          aria-expanded={!collapsed}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[13px] text-muted hover:text-ink"
        >
          <Icon name="chevron-down" className={`size-4 shrink-0 transition-transform ${collapsed ? "-rotate-90" : ""}`} />
          <span className="min-w-0 truncate">{set.name}</span>
          <span className="shrink-0 rounded-full bg-subtle px-1.5 text-[11px] tabular-nums text-faint">{count}</span>
        </button>
        {editing && (
          <span className="hidden text-[11px] text-faint group-focus/set:inline">Đang chọn — Ctrl+V để dán ảnh hoặc link</span>
        )}
        {queued > 0 && <span className="text-[11px] text-brand-ink">Đang tải {queued} ảnh…</span>}
      </div>

      {!collapsed && (
        <div className="px-4 pb-4">
          {images.length === 0 && !editing ? (
            <p className="text-xs text-faint">Chưa có ảnh — bấm Sửa để thêm.</p>
          ) : (
            <div className="grid grid-cols-3 gap-2">
              {images.map((image, index) => (
                <div key={image.id} className="group/pic relative">
                  <a href={image.url} target="_blank" rel="noreferrer" tabIndex={editing ? -1 : undefined} className="block">
                    {/* eslint-disable-next-line @next/next/no-img-element -- private files behind /api/files */}
                    <img src={image.thumbUrl} alt="" loading="lazy" className="aspect-[4/3] w-full rounded-xl bg-subtle object-cover" />
                  </a>
                  {editing && (
                    <div className="absolute inset-x-1 top-1 flex justify-between opacity-0 transition-opacity group-hover/pic:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
                      <span className="flex gap-0.5">
                        <PicButton label="Sang trái" icon="chevron-left" disabled={index === 0} onClick={() => change(() => moveItemImage(galleryId, image.id, -1))} />
                        <PicButton
                          label="Sang phải"
                          icon="chevron-right"
                          disabled={index === images.length - 1}
                          onClick={() => change(() => moveItemImage(galleryId, image.id, 1))}
                        />
                      </span>
                      <PicButton
                        label="Xoá ảnh"
                        icon="x"
                        onClick={async () => {
                          const sure = await confirmDialog({ title: "Xoá ảnh này?", confirm: "Xoá ảnh", danger: true });
                          if (sure) change(() => removeItemImage(galleryId, image.id));
                        }}
                      />
                    </div>
                  )}
                </div>
              ))}
              {Array.from({ length: Math.min(queued, MAX_SET_IMAGES - images.length) }, (_, index) => (
                <div key={`q${index}`} className="aspect-[4/3] w-full animate-pulse rounded-xl bg-subtle" />
              ))}
              {editing && room > 0 && (
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setMenu((value) => !value)}
                    aria-haspopup="menu"
                    aria-expanded={menu}
                    className="flex aspect-[4/3] w-full flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-line-strong px-2 text-center text-[11px] leading-snug text-muted hover:border-brand hover:text-ink"
                  >
                    <Icon name="plus" className="size-4" />
                    Thêm ảnh
                  </button>
                  {menu && (
                    <div role="menu" className="popover absolute top-full left-0 z-30 mt-1 w-72 max-w-[80vw] p-2">
                      <button type="button" role="menuitem" onClick={() => fileRef.current?.click()} className="menu-item">
                        <Icon name="plus" /> Tải ảnh lên từ máy
                      </button>
                      <div className="mt-1 flex gap-1.5 px-1 pb-1">
                        <input
                          value={link}
                          onChange={(event) => {
                            event.stopPropagation();
                            setLink(event.target.value);
                          }}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") {
                              event.preventDefault();
                              acceptLink(link);
                            }
                            if (event.key === "Escape") setMenu(false);
                          }}
                          placeholder="Dán link ảnh…"
                          aria-label="Link ảnh"
                          autoFocus
                          className="input input-sm min-w-0 flex-1"
                        />
                        <button type="button" onClick={() => acceptLink(link)} disabled={!link.trim()} className="btn btn-primary btn-sm">
                          Thêm
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
          {editing && (
            <p className="mt-2 text-[11px] text-faint">
              Bấm vào khung này rồi Ctrl+V để dán ảnh hoặc link, hoặc kéo thả ảnh vào. Ảnh được lưu ngay, không cần bấm Lưu.
            </p>
          )}
          {error && <p className="mt-2 text-[11px] text-danger">{error}</p>}
        </div>
      )}

      {editing && (
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(event) => {
            // Saved on its own: it must not mark the edit form as changed.
            event.stopPropagation();
            acceptFiles(event.target.files);
            event.target.value = "";
            setMenu(false);
          }}
        />
      )}
    </section>
  );
}

function PicButton({
  label,
  icon,
  onClick,
  disabled,
}: {
  label: string;
  icon: "chevron-left" | "chevron-right" | "x";
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className="grid size-6 place-items-center rounded-full bg-black/55 text-white backdrop-blur-sm hover:bg-black/75 disabled:opacity-30"
    >
      <Icon name={icon} className="size-3.5" />
    </button>
  );
}
