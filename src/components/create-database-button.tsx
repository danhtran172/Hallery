"use client";

import { useState } from "react";
import { CreateDatabaseDialog } from "@/components/create-database-dialog";
import { Icon } from "@/components/icons";

/** Opens the create-a-database dialog for a workspace, outside any gallery. */
export function CreateDatabaseButton({
  workspaceId,
  className = "btn btn-secondary btn-sm",
  notion = true,
  label = "Tạo database mới",
}: {
  workspaceId: string;
  className?: string;
  /** False for a workspace started without Notion (lib/workspace-kind). */
  notion?: boolean;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={className}>
        <Icon name="database" />
        {label}
      </button>
      {open && <CreateDatabaseDialog workspaceId={workspaceId} notion={notion} onClose={() => setOpen(false)} />}
    </>
  );
}

/**
 * The tile that ends a Notion-less workspace's grid: where a Notion workspace offers "pick a
 * database", this one makes a gallery on the spot. `defaultOpen` is the welcome screen's
 * hand-off — "Bắt đầu trên Hallery" lands here with the dialog already up.
 */
export function CreateGalleryTile({
  workspaceId,
  first,
  defaultOpen = false,
}: {
  workspaceId: string;
  /** Nothing in the workspace yet: the tile says so. */
  first: boolean;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="group flex h-full min-h-48 w-full flex-col items-center justify-center gap-3 rounded-3xl border-2 border-dashed border-line-strong p-6 text-sm text-muted transition-colors hover:border-brand hover:bg-brand-soft/50 hover:text-brand-ink"
      >
        <span className="flex size-11 items-center justify-center rounded-2xl bg-subtle transition-colors group-hover:bg-surface">
          <Icon name="plus" className="size-5" />
        </span>
        {first ? "Tạo gallery đầu tiên" : "Tạo gallery"}
      </button>
      {open && <CreateDatabaseDialog workspaceId={workspaceId} notion={false} onClose={() => setOpen(false)} />}
    </>
  );
}
