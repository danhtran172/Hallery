"use client";

import { useState } from "react";
import { AccountDialog, Avatar } from "@/components/auth/account-dialog";
import type { Account } from "@/lib/auth/account-types";

/** The signed-in account at the foot of the sidebar; opens account settings. */
export function AccountButton({ account, compact = false }: { account: Account; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const name = account.username ?? account.email;

  return (
    <>
      {compact ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={`Tài khoản: ${name}`}
          title={`Tài khoản: ${name}`}
          className="btn btn-ghost btn-sm btn-icon"
        >
          <Avatar name={name} size="sm" />
        </button>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="flex h-10 w-full items-center gap-2.5 rounded-xl px-2 text-left transition-colors hover:bg-surface/60"
        >
          <Avatar name={name} size="sm" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium text-ink">{name}</span>
            <span className="block truncate text-[11px] text-faint">Tài khoản</span>
          </span>
        </button>
      )}
      {open && <AccountDialog account={account} onClose={() => setOpen(false)} />}
    </>
  );
}
