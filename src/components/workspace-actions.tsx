"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { removeWorkspace } from "@/app/connect/actions";
import { confirmDialog } from "@/components/confirm-dialog";
import { Icon } from "@/components/icons";
import { useDismiss } from "@/lib/use-dismiss";

/**
 * Per-workspace actions on the dashboard, behind one "⋯": the things done to a workspace
 * once in a while. Adding a gallery is the tile at the end of the workspace's grid, so it
 * is not repeated here. Removing only ever affects Hallery's own records — which, for a
 * native gallery, are its data.
 */
export function WorkspaceActions({
  workspaceId,
  name,
  galleryCount,
  nativeCount = 0,
  local = false,
}: {
  workspaceId: string;
  name: string;
  galleryCount: number;
  /** Galleries kept in Hallery, whose data exists nowhere else. */
  nativeCount?: number;
  /** Started without Notion: there is no token to renew, only one to add. */
  local?: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => setOpen(false));

  async function remove() {
    setOpen(false);
    const lost = local
      ? galleryCount > 0
        ? `${galleryCount} gallery cùng cấu hình hiển thị, bố cục và view của chúng sẽ bị xoá khỏi Hallery.`
        : "Workspace này chưa có gallery nào."
      : galleryCount > 0
        ? `${galleryCount} gallery cùng cấu hình hiển thị, bố cục và view của chúng sẽ bị xoá khỏi Hallery. Dữ liệu trong Notion không bị đụng tới.`
        : "Dữ liệu trong Notion không bị đụng tới.";
    const native =
      nativeCount > 0
        ? ` CẢNH BÁO: ${nativeCount} gallery lưu trên Hallery cũng bị xoá — item, ảnh và tệp của chúng mất vĩnh viễn.`
        : "";
    const sure = await confirmDialog({
      title: `Gỡ “${name}” khỏi Hallery?`,
      body: lost + native,
      confirm: "Gỡ workspace",
      danger: true,
    });
    if (!sure) return;
    startTransition(() => removeWorkspace(workspaceId));
  }

  return (
    <div ref={ref} className="relative flex items-center gap-1">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        disabled={pending}
        aria-label={`Tuỳ chọn workspace ${name}`}
        title="Tuỳ chọn workspace"
        aria-haspopup="menu"
        aria-expanded={open}
        className="btn btn-ghost btn-sm btn-icon"
      >
        <Icon name="more" />
      </button>
      {open && (
        <div role="menu" className="popover absolute top-full right-0 z-30 mt-1 w-60 p-1.5">
          <Link role="menuitem" href={`/connect?workspace=${workspaceId}`} className="menu-item" onClick={() => setOpen(false)}>
            <Icon name={local ? "plug" : "key"} />
            {local ? "Kết nối Notion cho workspace này" : "Kết nối lại bằng token mới"}
          </Link>
          <button type="button" role="menuitem" onClick={remove} className="menu-item text-danger hover:text-danger [&_svg]:text-danger">
            <Icon name="trash" />
            {pending ? "Đang gỡ…" : "Gỡ workspace khỏi Hallery"}
          </button>
        </div>
      )}
    </div>
  );
}
