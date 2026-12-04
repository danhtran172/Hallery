"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { createDatabase, loadParentPages } from "@/app/database-actions";
import { Icon } from "@/components/icons";
import { ModalFrame } from "@/components/modal-frame";
import { confirmDialog } from "@/components/confirm-dialog";
import type { ParentPage } from "@/lib/notion-listing";
import {
  CATEGORY_TABLE_COLUMNS,
  NEW_DATABASE_DEFAULTS,
  propertyTypesFor,
  validateNewDatabase,
  type NewDatabaseHome,
  type NewDatabaseKind,
  type NewProperty,
  type NewPropertyType,
} from "@/lib/new-database";

const parentKey = (workspaceId: string) => `hallery:new-db-parent:${workspaceId}`;

function rememberedParent(workspaceId: string): string | null {
  try {
    return window.localStorage.getItem(parentKey(workspaceId));
  } catch {
    return null;
  }
}

function rememberParent(workspaceId: string, pageId: string) {
  try {
    window.localStorage.setItem(parentKey(workspaceId), pageId);
  } catch {
    // Only a convenience: next time the first page is preselected instead.
  }
}

/**
 * Creates a database — kept in Hallery, or in Notion — and opens it as a gallery — on its own, or as a tab of
 * `parentGallery` when started from a gallery's view bar.
 */
export function CreateDatabaseDialog({
  workspaceId,
  parentGallery,
  notion = true,
  onClose,
}: {
  workspaceId: string;
  parentGallery?: { id: string; name: string };
  /** False for a workspace started without Notion: the database can only live in Hallery, so the choice is not shown. */
  notion?: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const [home, setHome] = useState<NewDatabaseHome>("hallery");
  const [kind, setKind] = useState<NewDatabaseKind>("table");
  const [pages, setPages] = useState<ParentPage[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [parentPageId, setParentPageId] = useState("");
  const [title, setTitle] = useState("");
  const [icon, setIcon] = useState("");
  const [titleName, setTitleName] = useState(NEW_DATABASE_DEFAULTS.titleName);
  const [properties, setProperties] = useState<NewProperty[]>(NEW_DATABASE_DEFAULTS.properties);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  /** Bumped by "Tải lại" after the owner shares a page in Notion. */
  const [attempt, setAttempt] = useState(0);

  // Notion's pages are only asked for once the database is going there.
  const wantsPages = home === "notion";
  useEffect(() => {
    if (!wantsPages) return;
    let live = true;
    loadParentPages(workspaceId)
      .then((result) => {
        if (!live) return;
        if ("error" in result) {
          setLoadError(result.error);
          return;
        }
        setPages(result.pages);
        const remembered = rememberedParent(workspaceId);
        const pick = result.pages.find((page) => page.id === remembered) ?? result.pages[0];
        if (pick) setParentPageId(pick.id);
      })
      .catch(() => live && setLoadError("Không tải được danh sách trang từ Notion. Thử lại sau."));
    return () => {
      live = false;
    };
  }, [workspaceId, attempt, wantsPages]);

  function reload() {
    setPages(null);
    setLoadError(null);
    setAttempt((value) => value + 1);
  }

  const dirty = title.trim() !== "" || icon.trim() !== "";

  async function requestClose() {
    if (pending) return;
    if (
      dirty &&
      !(await confirmDialog({
        title: "Bỏ database đang tạo dở?",
        body: "Tên và các cột vừa nhập sẽ mất.",
        confirm: "Bỏ",
        cancel: "Tạo tiếp",
        danger: true,
      }))
    ) {
      return;
    }
    onClose();
  }

  function switchHome(next: NewDatabaseHome) {
    setHome(next);
    setError(null);
    // A column type the other side cannot make becomes plain text rather than an error.
    const allowed = new Set<string>(propertyTypesFor(next).map((entry) => entry.type));
    setProperties((list) => list.map((entry) => (allowed.has(entry.type) ? entry : { ...entry, type: "rich_text" })));
  }

  /** A Category table starts with a colour and a description; untouched columns follow the kind. */
  function switchKind(next: NewDatabaseKind) {
    setKind(next);
    const untouched = (list: NewProperty[]) => JSON.stringify(properties) === JSON.stringify(list);
    if (next === "category" && untouched(NEW_DATABASE_DEFAULTS.properties)) setProperties(CATEGORY_TABLE_COLUMNS);
    if (next === "table" && untouched(CATEGORY_TABLE_COLUMNS)) setProperties(NEW_DATABASE_DEFAULTS.properties);
  }

  function updateProperty(index: number, patch: Partial<NewProperty>) {
    setProperties((list) => list.map((entry, at) => (at === index ? { ...entry, ...patch } : entry)));
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const input = { home, kind, parentPageId, title, icon, titleName, properties };
    const checked = validateNewDatabase(input);
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    setError(null);
    startTransition(async () => {
      try {
        const result = await createDatabase(workspaceId, checked.value, parentGallery?.id ?? null);
        if ("error" in result) {
          setError(result.error);
          return;
        }
        if (home === "notion") rememberParent(workspaceId, parentPageId);
        onClose();
        router.push(`/galleries/${result.galleryId}`);
      } catch {
        setError("Không tạo được database. Thử lại sau giây lát.");
      }
    });
  }

  return (
    <ModalFrame
      title="Tạo database mới"
      subtitle={
        parentGallery ? (
          <>
            Tạo xong sẽ thêm làm tab của <b className="font-medium text-ink-soft">{parentGallery.name}</b>.
          </>
        ) : (
          "Tạo xong sẽ mở ngay làm gallery."
        )
      }
      onClose={requestClose}
      width="max-w-xl"
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div className="grid grid-cols-[4.5rem_1fr] gap-3">
          <div>
            <label className="field-label" htmlFor="new-db-icon">
              Icon
            </label>
            <input
              id="new-db-icon"
              value={icon}
              onChange={(event) => setIcon(event.target.value)}
              placeholder="🖼️"
              aria-describedby="new-db-icon-hint"
              className="input text-center text-lg"
            />
          </div>
          <div>
            <label className="field-label" htmlFor="new-db-title">
              Tên database
            </label>
            <input
              id="new-db-title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              autoFocus
              required
              maxLength={200}
              placeholder="VD: Bộ sưu tập sách"
              className="input text-base font-medium"
            />
          </div>
        </div>
        <p id="new-db-icon-hint" className="-mt-2 text-xs text-faint">
          Icon là một emoji, có thể để trống.
        </p>

        {notion && (
        <div>
          <p className="field-label">Lưu ở</p>
          <div role="radiogroup" aria-label="Lưu ở" className="segmented w-full">
            {(
              [
                { value: "hallery", label: "Hallery", icon: "database" },
                { value: "notion", label: "Notion", icon: "external" },
              ] as const
            ).map((option) => (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={home === option.value}
                onClick={() => switchHome(option.value)}
                className="flex-1 justify-center"
              >
                <Icon name={option.icon} className="size-3.5" />
                {option.label}
              </button>
            ))}
          </div>
          <p className="mt-1.5 text-xs text-faint">
            {home === "hallery"
              ? "Dữ liệu nằm trong database của Hallery — nhanh, không qua Notion, sửa được cả cột về sau."
              : "Tạo database thật trong Notion. Sau khi tạo, Hallery không sửa cấu trúc của nó nữa."}
          </p>
        </div>
        )}

        {home === "hallery" && (
          <div>
            <p className="field-label">Loại bảng</p>
            <div role="radiogroup" aria-label="Loại bảng" className="grid gap-2 sm:grid-cols-2">
              {(
                [
                  { value: "table", label: "Bảng thường", hint: "Gallery / bảng dữ liệu như mọi bảng khác.", icon: "database" },
                  {
                    value: "category",
                    label: "Bảng Category",
                    hint: "Danh mục có tên, màu, mô tả — bảng khác chọn từ đây qua cột Category.",
                    icon: "tag",
                  },
                ] as const
              ).map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={kind === option.value}
                  onClick={() => switchKind(option.value)}
                  className={`flex items-start gap-2.5 rounded-xl px-3 py-2.5 text-left ring-1 transition-colors ${
                    kind === option.value ? "bg-brand-soft ring-brand" : "bg-surface ring-line hover:ring-line-strong"
                  }`}
                >
                  <Icon name={option.icon} className={`mt-0.5 size-4 ${kind === option.value ? "text-brand" : "text-muted"}`} />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-ink">{option.label}</span>
                    <span className="block text-xs text-muted">{option.hint}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {home === "notion" && (
          <div>
            <label className="field-label" htmlFor="new-db-parent">
              Đặt trong trang Notion
            </label>
            {loadError ? (
              <div className="flex items-start gap-2 rounded-xl bg-danger-soft px-3.5 py-2.5 text-sm text-danger">
                <p className="flex-1">{loadError}</p>
                <button type="button" onClick={reload} className="btn btn-secondary btn-sm">
                  Tải lại
                </button>
              </div>
            ) : !pages ? (
              <p className="input flex items-center text-faint">Đang tải các trang…</p>
            ) : pages.length === 0 ? (
              <div className="flex items-start gap-2 rounded-xl bg-subtle px-3.5 py-2.5 text-sm text-muted">
                <p className="flex-1">
                  Integration chưa được chia sẻ trang nào — Notion chỉ cho tạo database bên trong một trang. Mở một trang trong
                  Notion → <b>•••</b> → <b>Connections</b> → thêm integration, rồi bấm Tải lại.
                </p>
                <button type="button" onClick={reload} className="btn btn-secondary btn-sm">
                  Tải lại
                </button>
              </div>
            ) : (
              <select
                id="new-db-parent"
                value={parentPageId}
                onChange={(event) => setParentPageId(event.target.value)}
                className="input"
              >
                {pages.map((page) => (
                  <option key={page.id} value={page.id}>
                    {page.icon ? `${page.icon} ` : ""}
                    {page.title}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}

        <fieldset className="flex flex-col gap-2">
          <legend className="field-label">Cột</legend>
          <div className="flex items-center gap-2">
            <input
              value={titleName}
              onChange={(event) => setTitleName(event.target.value)}
              aria-label="Tên cột tiêu đề"
              className="input input-sm flex-1"
            />
            <span className="flex h-8 w-36 shrink-0 items-center rounded-lg bg-subtle px-2.5 text-[13px] text-muted">Tiêu đề</span>
            <span className="size-8 shrink-0" aria-hidden />
          </div>
          {properties.map((property, index) => (
            <div key={index} className="flex items-center gap-2">
              <input
                value={property.name}
                onChange={(event) => updateProperty(index, { name: event.target.value })}
                aria-label={`Tên cột ${index + 2}`}
                placeholder="Tên cột"
                className="input input-sm flex-1"
              />
              <select
                value={property.type}
                onChange={(event) => updateProperty(index, { type: event.target.value as NewPropertyType })}
                aria-label={`Kiểu cột ${property.name || index + 2}`}
                className="input input-sm w-36 shrink-0"
              >
                {propertyTypesFor(home).map((entry) => (
                  <option key={entry.type} value={entry.type}>
                    {entry.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => setProperties((list) => list.filter((_, at) => at !== index))}
                aria-label={`Bỏ cột ${property.name || index + 2}`}
                className="btn btn-ghost btn-sm btn-icon size-8 text-muted"
              >
                <Icon name="x" />
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() => setProperties((list) => [...list, { name: "", type: "rich_text" }])}
            className="btn btn-ghost btn-sm self-start text-muted"
          >
            <Icon name="plus" />
            Thêm cột
          </button>
          <p className="text-xs text-faint">
            Cột “Ảnh / tệp” đầu tiên sẽ làm ảnh bìa của card.{" "}
            {home === "hallery"
              ? "Thêm, đổi tên hay xoá cột về sau ở Tuỳ chỉnh → Cấu trúc."
              : "Sau khi tạo, Hallery không sửa cấu trúc database này nữa — thêm cột về sau thì làm trong Notion."}
          </p>
        </fieldset>

        {error && (
          <p role="alert" className="rounded-xl bg-danger-soft px-3.5 py-2.5 text-sm text-danger">
            {error}
          </p>
        )}

        <div className="flex gap-2">
          <button type="submit" disabled={pending || (home === "notion" && (!pages || pages.length === 0))} className="btn btn-primary">
            <Icon name="database" />
            {pending ? "Đang tạo…" : "Tạo database"}
          </button>
          <button type="button" onClick={requestClose} disabled={pending} className="btn btn-secondary">
            Huỷ
          </button>
        </div>
      </form>
    </ModalFrame>
  );
}
