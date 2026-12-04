"use client";

import { confirmDialog } from "@/components/confirm-dialog";

/**
 * One app-wide "there are unsaved edits" flag. The item editor raises it while its form has
 * changes; whatever is about to throw those changes away — closing the popup, stepping to the
 * next item — asks first.
 */
let unsaved = false;

export function setUnsaved(value: boolean) {
  unsaved = value;
}

/** True when it is fine to leave: nothing unsaved, or the reader agreed to drop it. */
export async function confirmLeave(): Promise<boolean> {
  if (!unsaved) return true;
  const leave = await confirmDialog({
    title: "Bỏ các thay đổi chưa lưu?",
    body: "Bạn đang sửa dở item này. Những gì vừa nhập sẽ mất.",
    confirm: "Bỏ thay đổi",
    cancel: "Sửa tiếp",
    danger: true,
  });
  if (leave) unsaved = false;
  return leave;
}
