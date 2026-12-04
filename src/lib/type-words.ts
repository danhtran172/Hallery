/** Property types by the word the editors show for them, instead of Notion's identifiers. */
export const TYPE_WORDS: Record<string, string> = {
  title: "Tiêu đề",
  rich_text: "Văn bản",
  number: "Số",
  select: "Chọn một",
  multi_select: "Chọn nhiều",
  status: "Trạng thái",
  date: "Ngày",
  checkbox: "Checkbox",
  url: "URL",
  email: "Email",
  phone_number: "SĐT",
  files: "Tệp",
  relation: "Liên kết",
  rollup: "Rollup",
  formula: "Công thức",
  people: "Người",
  created_time: "Ngày tạo",
  last_edited_time: "Sửa cuối",
  created_by: "Người tạo",
  last_edited_by: "Người sửa",
  unique_id: "ID",
  button: "Nút",
  color: "Màu",
  key: "Key",
  category: "Category",
};

/** A type's word, with what a formula or rollup gives back: "Công thức → Số". */
export function typeWord(type: string, resolvedType?: string | null): string {
  const base = TYPE_WORDS[type] ?? type;
  if (!resolvedType) return base;
  const result =
    resolvedType === "string" ? "Chữ" : resolvedType === "boolean" ? "Đúng/Sai" : resolvedType === "array" ? "Danh sách" : (TYPE_WORDS[resolvedType] ?? resolvedType);
  return `${base} → ${result}`;
}
