"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { convertToNative } from "@/app/galleries/[galleryId]/native-actions";
import { Icon } from "@/components/icons";
import { ModalFrame } from "@/components/modal-frame";
import { toast } from "@/components/toaster";

/**
 * Asks before moving a Notion gallery's data into Hallery, and says plainly what changes:
 * it is one way, the Notion copy stops being read, and some values stop updating.
 */
export function ConvertGalleryDialog({
  galleryId,
  name,
  onClose,
}: {
  galleryId: string;
  name: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function convert() {
    setError(null);
    startTransition(async () => {
      try {
        const result = await convertToNative(galleryId);
        if (result.error !== null) {
          setError(result.error);
          return;
        }
        const lost = result.lost > 0 ? ` ${result.lost} tệp không tải được từ Notion nên bị bỏ qua.` : "";
        toast(`Đã chuyển ${result.items.toLocaleString("vi-VN")} item, ${result.files} tệp sang Hallery.${lost}`, result.lost ? "error" : undefined);
        onClose();
        router.refresh();
      } catch {
        setError("Chuyển không thành công — gallery vẫn đọc từ Notion như cũ. Thử lại sau giây lát.");
      }
    });
  }

  return (
    <ModalFrame
      title="Chuyển sang lưu trên Hallery"
      subtitle={
        <>
          Sao chép toàn bộ <b className="font-medium text-ink-soft">{name}</b> vào database của Hallery, rồi quản lý ở đây
          từ giờ.
        </>
      }
      onClose={() => !pending && onClose()}
      width="max-w-lg"
    >
      <div className="flex flex-col gap-4 text-sm text-ink-soft">
        <ul className="flex list-disc flex-col gap-1.5 pl-5">
          <li>
            <b className="font-medium text-ink">Một chiều.</b> Sau khi chuyển, Hallery không đọc Notion nữa — sửa trong
            Notion sẽ không hiện ở đây, sửa ở đây cũng không về Notion. Database trong Notion được để nguyên.
          </li>
          <li>
            Ảnh và tệp Notion đang giữ được tải về Supabase (ảnh nén còn tối đa Full HD). Link ngoài vẫn là link.
          </li>
          <li>
            Ảnh đầu tiên trong nội dung page được giữ (nếu gallery dùng nó làm ảnh bìa); phần nội dung còn lại không chuyển.
          </li>
          <li>
            Công thức, rollup, liên kết, người: giữ nguyên giá trị hiện tại nhưng <b className="font-medium text-ink">không tự
            cập nhật nữa</b>.
          </li>
          <li>Bố cục, view, cấu hình hiển thị giữ nguyên.</li>
        </ul>
        <p className="text-xs text-faint">
          Có thể mất vài phút với database lớn hoặc nhiều ảnh — giữ trang này mở cho tới khi xong.
        </p>

        {error && (
          <p role="alert" className="rounded-xl bg-danger-soft px-3.5 py-2.5 text-danger">
            {error}
          </p>
        )}

        <div className="flex gap-2">
          <button type="button" onClick={convert} disabled={pending} className="btn btn-primary">
            <Icon name="database" />
            {pending ? "Đang chuyển…" : "Chuyển sang Hallery"}
          </button>
          <button type="button" onClick={onClose} disabled={pending} className="btn btn-secondary">
            Huỷ
          </button>
        </div>
      </div>
    </ModalFrame>
  );
}
