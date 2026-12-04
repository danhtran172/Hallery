/*
 * "Lấy thông minh": which piece of the page goes into which property.
 *
 * A property is matched by its name first (Vietnamese or English, accents ignored — "Tác
 * giả", "tac gia", "Author" all mean the author) and by its type second: a lone URL
 * property gets the page address, a select whose options appear among the page's tags
 * gets that option. Every filled value says where it came from, so a wrong guess is easy
 * to spot and fix. Pure functions; the panel feeds them the extracted page and the schema.
 */

export function normalize(value) {
  return String(value ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/đ/g, "d")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** What a property name can mean. Earlier words weigh more within a key. */
const SYNONYMS = {
  url: ["url", "link", "lien ket", "duong dan", "href", "website", "web", "trang web", "nguon", "source", "source url"],
  description: ["mo ta", "description", "desc", "tom tat", "summary", "gioi thieu", "noi dung", "content", "excerpt", "about", "synopsis", "cot truyen", "plot", "overview"],
  note: ["ghi chu", "note", "notes", "trich dan", "quote", "highlight", "doan chon", "selection", "clip"],
  author: ["tac gia", "author", "authors", "artist", "hoa si", "nguoi tao", "creator", "by", "kenh", "channel", "developer", "developers", "nha phat trien", "dev", "studio", "uploader", "writer", "circle", "director", "dao dien", "ca si", "singer", "brand", "thuong hieu"],
  publisher: ["publisher", "nha phat hanh", "nha xuat ban", "phat hanh boi", "nxb"],
  published: ["ngay phat hanh", "release", "release date", "released", "phat hanh", "published", "publish date", "ngay dang", "ngay xuat ban", "date published", "ra mat", "premiere", "nam", "year", "ngay ra mat"],
  added: ["ngay them", "ngay luu", "ngay tao", "added", "date added", "saved", "saved at", "created", "clipped", "ngay"],
  tags: ["tags", "tag", "the", "genre", "genres", "the loai", "category", "categories", "danh muc", "keywords", "tu khoa", "chu de", "topic", "topics", "labels", "nhan"],
  price: ["gia", "price", "cost", "chi phi", "gia tien", "gia ban"],
  rating: ["rating", "diem", "score", "danh gia", "rate", "stars", "sao"],
  site: ["site", "trang", "website name", "nen tang", "platform", "domain", "san", "store", "cua hang", "nguon"],
  duration: ["thoi luong", "duration", "length", "runtime", "time"],
  type: ["loai", "type", "kind", "format", "dang", "kieu"],
  language: ["ngon ngu", "language", "lang"],
};

/** Which keys a property type can hold, best first. */
const ACCEPTS = {
  title: ["title"],
  rich_text: ["description", "note", "author", "publisher", "tags", "site", "url", "price", "rating", "duration", "published", "type", "language"],
  url: ["url"],
  number: ["price", "rating", "duration"],
  date: ["published", "added"],
  select: ["site", "type", "author", "publisher", "tags", "rating", "language"],
  status: ["type", "site", "tags"],
  multi_select: ["tags", "author", "publisher", "site", "type", "language"],
  checkbox: [],
  email: [],
  phone_number: [],
};

const SOURCE_LABEL = {
  title: "tiêu đề trang",
  url: "địa chỉ trang",
  description: "mô tả trang",
  note: "đoạn đang chọn",
  author: "tác giả",
  publisher: "nhà phát hành",
  published: "ngày phát hành",
  added: "hôm nay",
  tags: "tag của trang",
  price: "giá",
  rating: "đánh giá",
  site: "tên trang",
  duration: "thời lượng",
  type: "loại nội dung",
  language: "ngôn ngữ",
};

/** How well a property's name says it holds `key`: 3 exact, 2 whole word(s), 0 none. */
function nameScore(name, key) {
  const words = ` ${normalize(name)} `;
  let best = 0;
  for (const synonym of SYNONYMS[key] ?? []) {
    if (words.trim() === synonym) return 3;
    if (words.includes(` ${synonym} `)) best = Math.max(best, synonym.includes(" ") ? 2.5 : 2);
  }
  return best;
}

export function todayString(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** The page's value for a key, in the shape a property type wants — or null. */
function valueFor(key, type, page) {
  const list = (value) => (Array.isArray(value) ? value : String(value ?? "").split(/\s*,\s*/)).filter(Boolean);
  switch (key) {
    case "title":
      return page.title || null;
    case "url":
      return page.canonical || page.url || null;
    case "description":
      return page.description || null;
    case "note":
      return page.selection || null;
    case "author":
      return type === "multi_select" ? list(page.author) : page.author || null;
    case "publisher":
      return type === "multi_select" ? list(page.publisher) : page.publisher || null;
    case "published":
      return page.published || null;
    case "added":
      return type === "date" ? todayString() : null;
    case "tags":
      if (!page.tags?.length) return null;
      return type === "rich_text" ? page.tags.join(", ") : page.tags;
    case "price":
      if (!page.price) return null;
      return type === "number" ? page.price.amount : page.price.text || String(page.price.amount);
    case "rating":
      if (!page.rating) return null;
      if (type === "number") return page.rating.value;
      return page.rating.text || `${page.rating.value}/${page.rating.best}`;
    case "site":
      return type === "multi_select" ? list(page.siteName) : page.siteName || null;
    case "duration":
      if (page.duration == null) return null;
      return type === "number" ? page.duration : `${Math.floor(page.duration / 60) ? `${Math.floor(page.duration / 60)} giờ ` : ""}${page.duration % 60} phút`;
    case "type":
      return page.type ? (type === "multi_select" ? [page.type] : page.type) : null;
    case "language":
      return page.language || null;
    default:
      return null;
  }
}

/** The option a free value names, compared without accents or case. */
function optionMatching(options, value) {
  const wanted = normalize(value);
  if (!wanted) return null;
  return options.find((option) => normalize(option) === wanted) ?? null;
}

/** Options of a select that appear, as whole words, somewhere in the page's words. */
function optionsMentioned(options, page) {
  const haystack = ` ${normalize([page.title, page.siteName, page.type, ...(page.tags ?? []), ...(page.genres ?? [])].join(" | "))} `;
  return options.filter((option) => {
    const needle = normalize(option);
    return needle.length >= 2 && haystack.includes(` ${needle} `);
  });
}

/**
 * Fits a value to a select-like property. A select may take a new option (Hallery creates
 * it, as Notion does when a page is given one); a status may not.
 */
function fitChoice(field, value) {
  const options = field.options ?? [];
  if (field.type === "multi_select") {
    const wanted = (Array.isArray(value) ? value : [value]).filter(Boolean);
    const matched = [];
    const extra = [];
    for (const item of wanted) {
      const option = optionMatching(options, item);
      if (option) matched.push(option);
      else extra.push(String(item).replace(/,/g, " ").trim());
    }
    // A brand-new multi-select has nothing to match against; the page's own tags start it.
    if (options.length === 0) return { value: [...new Set(extra)].slice(0, 8), suggestions: [...new Set(extra)].slice(8, 30) };
    return { value: [...new Set(matched)], suggestions: [...new Set(extra)].slice(0, 30) };
  }
  const first = Array.isArray(value) ? value : [value];
  for (const item of first) {
    const option = optionMatching(options, item);
    if (option) return { value: option, suggestions: [] };
  }
  if (field.type === "status") return { value: null, suggestions: [] };
  const raw = String(first[0] ?? "").replace(/,/g, " ").trim();
  return { value: raw || null, suggestions: [] };
}

/**
 * The first guess for every field: `{ values, sources, suggestions }`, keyed by field id.
 * `defaults` (the gallery's own form defaults) fill what the page has nothing for.
 */
export function smartFill(fields, page) {
  const values = {};
  const sources = {};
  const suggestions = {};
  const usedKeys = new Set();

  // Pass 1: names that say what they hold.
  const scored = [];
  for (const field of fields) {
    if (field.type === "title") {
      if (page.title) {
        values[field.id] = page.title;
        sources[field.id] = SOURCE_LABEL.title;
      }
      continue;
    }
    for (const key of ACCEPTS[field.type] ?? []) {
      const score = nameScore(field.label, key) || nameScore(field.name, key);
      if (score) scored.push({ field, key, score });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  const claimed = new Set();
  for (const { field, key } of scored) {
    if (claimed.has(field.id)) continue;
    const raw = valueFor(key, field.type, page);
    // "added" is always today; the rest need something on the page.
    if (raw == null || (Array.isArray(raw) && raw.length === 0) || raw === "") {
      // A name that clearly means this key still claims the field, so pass 2 leaves it alone.
      claimed.add(field.id);
      continue;
    }
    claimed.add(field.id);
    usedKeys.add(key);
    if (field.type === "select" || field.type === "status" || field.type === "multi_select") {
      const fitted = fitChoice(field, raw);
      if (fitted.value != null && !(Array.isArray(fitted.value) && fitted.value.length === 0)) {
        values[field.id] = fitted.value;
        sources[field.id] = SOURCE_LABEL[key];
      }
      if (fitted.suggestions.length) suggestions[field.id] = fitted.suggestions;
      continue;
    }
    values[field.id] = raw;
    sources[field.id] = SOURCE_LABEL[key];
  }

  // Pass 2: types that say it on their own.
  const urlFields = fields.filter((f) => f.type === "url" && !claimed.has(f.id));
  if (!usedKeys.has("url") && urlFields.length >= 1 && (page.canonical || page.url)) {
    values[urlFields[0].id] = page.canonical || page.url;
    sources[urlFields[0].id] = SOURCE_LABEL.url;
    claimed.add(urlFields[0].id);
  }
  for (const field of fields) {
    if (claimed.has(field.id)) continue;
    if ((field.type === "select" || field.type === "multi_select" || field.type === "status") && field.options?.length) {
      const mentioned = optionsMentioned(field.options, page);
      if (mentioned.length === 0) continue;
      values[field.id] = field.type === "multi_select" ? mentioned.slice(0, 10) : mentioned[0];
      sources[field.id] = "khớp lựa chọn";
    }
  }

  return { values, sources, suggestions };
}

/** What a picked part of the page gives a field of this type. */
export function valueFromPick(field, info) {
  switch (field.type) {
    case "url":
      return info.href || info.image || (/^https?:\/\//.test(info.text) ? info.text : null);
    case "number":
      return info.number;
    case "date":
      return info.date || null;
    case "checkbox":
      return Boolean(info.text);
    case "multi_select": {
      const fitted = fitChoice(field, info.list.length ? info.list : [info.text]);
      return fitted.value?.length ? fitted.value : info.list;
    }
    case "select":
    case "status":
      return fitChoice(field, info.text).value;
    default:
      return info.text || null;
  }
}

/** What kind of thing the page picker should look for on behalf of a field. */
export function pickKindFor(type) {
  if (type === "multi_select") return "list";
  if (type === "url") return "url";
  if (type === "date") return "date";
  if (type === "number") return "number";
  return "text";
}
