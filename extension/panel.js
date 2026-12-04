import { normalize, pickKindFor, smartFill, todayString, valueFromPick } from "./smart.js";

/*
 * Hallery Clipper's side panel. It reads the active tab (content.js), guesses a value for
 * every property of the chosen gallery (smart.js), lets the reader fix anything — by typing,
 * by clicking a part of the page, by picking pictures — and saves one new item through
 * Hallery's /api/clip routes, signed in with the browser's own Hallery session.
 */

const DEFAULT_SERVER = "http://localhost:3000";
const UPLOAD_PARALLEL = 3;
/** Pictures are sent one per request and kept under this, under Vercel's 4.5 MB body cap. */
const MAX_SEND_BYTES = 3.5 * 1024 * 1024;
const MAX_EDGE = 2560;

const state = {
  server: DEFAULT_SERVER,
  view: "loading", // loading | login | main | done | settings | error
  account: null,
  galleries: [],
  galleryId: null,
  schema: null,
  saved: [],
  tab: null,
  page: null,
  pageProblem: null,
  stale: false,
  values: {},
  sources: {},
  suggestions: {},
  images: {},
  activeTarget: null,
  showAll: false,
  picking: null,
  busy: null,
  error: null,
  result: null,
  loadError: null,
  pickedThisRound: [],
};

let uid = 0;
const nextId = () => `i${++uid}`;

/* ---------------------------------------------------------------- tiny DOM helper */

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue;
    if (key === "class") el.className = value;
    else if (key === "style") el.style.cssText = value;
    else if (key === "html") el.innerHTML = value;
    else if (key === "value") el.value = value;
    else if (key.startsWith("on")) el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key in el && typeof value !== "string") el[key] = value;
    else el.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

const ICON = {
  gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
  refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/></svg>',
  target: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.5"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>',
  crop: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2v14a2 2 0 0 0 2 2h14"/><path d="M18 22V8a2 2 0 0 0-2-2H2"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
};
const icon = (name) => h("span", { html: ICON[name], style: "display:inline-grid" });

function toast(message) {
  const el = document.getElementById("toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove("show"), 2600);
}

/* ---------------------------------------------------------------- storage */

const store = {
  async get(key, fallback) {
    const result = await chrome.storage.local.get(key);
    return result[key] ?? fallback;
  },
  set(key, value) {
    return chrome.storage.local.set({ [key]: value });
  },
};

const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};

async function rulesFor(host, galleryId) {
  const all = await store.get("rules", {});
  return all[host]?.[galleryId] ?? {};
}
async function saveRule(host, galleryId, key, rule) {
  if (!host || !galleryId) return;
  const all = await store.get("rules", {});
  all[host] ??= {};
  all[host][galleryId] ??= {};
  if (rule) all[host][galleryId][key] = rule;
  else delete all[host][galleryId][key];
  await store.set("rules", all);
}

/* ---------------------------------------------------------------- Hallery API */

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function api(path, init = {}) {
  let response;
  try {
    response = await fetch(state.server.replace(/\/+$/, "") + path, {
      ...init,
      credentials: "include",
      headers: { "X-Hallery-Clip": "1", ...(init.headers ?? {}) },
    });
  } catch {
    throw new ApiError(`Không kết nối được tới ${state.server}. Hallery có đang chạy không?`, 0);
  }
  let body = null;
  try {
    body = await response.json();
  } catch {
    /* the proxy answers a missing session in plain text */
  }
  if (!response.ok) {
    const message = body?.error || (response.status === 401 ? "Cần đăng nhập Hallery." : `Hallery trả lỗi ${response.status}.`);
    throw new ApiError(message, response.status);
  }
  return body;
}

/* ---------------------------------------------------------------- the page */

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab ?? null;
}

async function ensureContent(tabId) {
  try {
    const answer = await chrome.tabs.sendMessage(tabId, { type: "ping" });
    if (answer?.ok) return;
  } catch {
    /* not injected yet */
  }
  await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
}

async function toPage(message) {
  return chrome.tabs.sendMessage(state.tab.id, message);
}

async function readPage(tab) {
  const fallback = { url: tab.url ?? "", canonical: tab.url ?? "", title: tab.title ?? "", host: hostOf(tab.url ?? ""), images: [], tags: [], favicon: tab.favIconUrl ?? "" };
  if (!/^https?:/.test(tab.url ?? "") && !/^file:/.test(tab.url ?? "")) {
    return { page: fallback, problem: "Trang này là trang của trình duyệt — tiện ích không đọc được, chỉ điền tay." };
  }
  try {
    await ensureContent(tab.id);
    const answer = await chrome.tabs.sendMessage(tab.id, { type: "extract" });
    if (!answer?.ok) throw new Error(answer?.error ?? "extract failed");
    return { page: { ...answer.data, favicon: answer.data.favicon || tab.favIconUrl || "" }, problem: null };
  } catch {
    return { page: fallback, problem: "Không đọc được nội dung trang này (trang bị chặn hoặc chưa tải xong). Tải lại trang rồi bấm ⟳." };
  }
}

/* ---------------------------------------------------------------- loading */

async function load({ keepGallery = false } = {}) {
  state.view = "loading";
  state.result = null;
  state.error = null;
  state.busy = null;
  state.stale = false;
  render();

  state.server = (await store.get("server", DEFAULT_SERVER)).replace(/\/+$/, "");
  const tab = await activeTab();
  state.tab = tab;
  if (!tab) {
    state.view = "error";
    state.loadError = "Không thấy tab nào đang mở.";
    return render();
  }

  const [galleriesResult, pageResult] = await Promise.allSettled([api("/api/clip"), readPage(tab)]);
  const { page, problem } = pageResult.status === "fulfilled" ? pageResult.value : { page: null, problem: null };
  state.page = page;
  state.pageProblem = problem;

  if (galleriesResult.status === "rejected") {
    const error = galleriesResult.reason;
    state.view = error.status === 401 || error.status === 403 ? "login" : "error";
    state.loadError = error.message;
    return render();
  }
  state.account = galleriesResult.value.account;
  state.galleries = galleriesResult.value.galleries;
  if (state.galleries.length === 0) {
    state.view = "error";
    state.loadError = "Tài khoản này chưa có gallery nào. Tạo một gallery trong Hallery trước.";
    return render();
  }

  const host = page?.host ?? "";
  const byHost = await store.get("hostGallery", {});
  const last = await store.get("lastGallery", null);
  const exists = (id) => id && state.galleries.some((g) => g.id === id);
  if (!(keepGallery && exists(state.galleryId))) {
    state.galleryId = exists(byHost[host]) ? byHost[host] : exists(last) ? last : state.galleries.find((g) => !g.hidden)?.id ?? state.galleries[0].id;
  }
  await loadGallery();
  await takePending();
}

async function loadGallery() {
  state.view = "loading";
  render();
  try {
    const query = state.page?.canonical || state.page?.url ? `?url=${encodeURIComponent(state.page.canonical || state.page.url)}` : "";
    const schema = await api(`/api/clip/${state.galleryId}${query}`);
    state.schema = schema;
    state.saved = schema.saved ?? [];
  } catch (error) {
    state.view = error.status === 401 ? "login" : "error";
    state.loadError = error.message;
    return render();
  }
  await fill();
  state.view = "main";
  render();
}

function defaultValueOf(field) {
  if (field.defaultMode === "none") return null;
  if (field.defaultMode === "today") return field.type === "date" ? todayString() : null;
  const raw = field.defaultValue ?? "";
  if (!raw) return null;
  if (field.type === "checkbox") return /^(on|true|1|x|yes|có)$/i.test(raw.trim());
  if (field.type === "multi_select") return raw.split(/\s*,\s*/).filter(Boolean);
  return raw;
}

/** First guesses for every field and picture, best source winning: remembered > page > form default. */
async function fill() {
  const { fields, imageTargets, defaultImageTarget } = state.schema;
  const page = state.page ?? { images: [], tags: [] };
  const guess = smartFill(fields, page);
  state.values = guess.values;
  state.sources = guess.sources;
  state.suggestions = guess.suggestions;
  state.images = Object.fromEntries(imageTargets.map((t) => [t.key, []]));
  state.activeTarget = defaultImageTarget;
  state.showAll = false;

  for (const field of fields) {
    if (isEmpty(state.values[field.id])) {
      const value = defaultValueOf(field);
      if (!isEmpty(value)) {
        state.values[field.id] = value;
        state.sources[field.id] = "mặc định của form";
      }
    }
  }

  // Pictures: the page's best one goes where the gallery reads its cover from; a site's
  // screenshots go to an image property that sounds like it wants them.
  const images = page.images ?? [];
  const main = images[0];
  if (main && defaultImageTarget) state.images[defaultImageTarget] = [toItem(main)];
  const shots = images.filter((image) => /screenshot/i.test(image.from));
  if (shots.length) {
    const target = imageTargets.find(
      (t) => t.key !== defaultImageTarget && t.max > 1 && /screen|chup|gallery|preview|album|anh|image|photo/.test(normalize(t.label)),
    );
    if (target) state.images[target.key] = shots.slice(0, target.max).map(toItem);
  }

  // Parts picked by hand on this site before.
  const rules = await rulesFor(page.host, state.galleryId);
  if (Object.keys(rules).length && !state.pageProblem) {
    try {
      const answer = await toPage({ type: "apply-rules", rules });
      for (const [key, info] of Object.entries(answer?.values ?? {})) {
        if (key.startsWith("img:")) {
          const targetKey = key.slice(4);
          const target = imageTargets.find((t) => t.key === targetKey);
          if (target && info.images?.length) state.images[targetKey] = info.images.slice(0, target.max).map(toItem);
          continue;
        }
        const field = fields.find((f) => f.id === key);
        if (!field) continue;
        const value = valueFromPick(field, info);
        if (!isEmpty(value)) {
          state.values[key] = value;
          state.sources[key] = "đã nhớ cho trang này";
        }
      }
    } catch {
      /* the page went away; guesses stand */
    }
  }
}

function toItem(image) {
  return { id: nextId(), src: image.src, w: image.w ?? 0, h: image.h ?? 0, from: image.from ?? "", selector: image.selector ?? "", blob: image.blob ?? null };
}

const isEmpty = (value) => value == null || value === "" || (Array.isArray(value) && value.length === 0);

/* ---------------------------------------------------------------- context-menu picks */

async function takePending() {
  const { pending } = await chrome.storage.session.get("pending");
  if (!pending || Date.now() - pending.at > 60_000 || state.view !== "main") return;
  await chrome.storage.session.remove("pending");
  if (pending.tabId !== state.tab?.id) return;
  applyPending(pending);
}

function applyPending(pending) {
  if (pending.kind === "image" && pending.srcUrl) {
    addImages(state.activeTarget, [{ src: pending.srcUrl, from: "chuột phải" }]);
    toast("Đã thêm ảnh vào " + targetLabel(state.activeTarget));
  } else if (pending.kind === "selection" && pending.text) {
    const field =
      state.schema.fields.find((f) => f.type === "rich_text" && /ghi chu|note|trich|quote|highlight|doan/.test(normalize(f.label))) ??
      state.schema.fields.find((f) => f.type === "rich_text" && /mo ta|description|noi dung|summary|tom tat/.test(normalize(f.label))) ??
      state.schema.fields.find((f) => f.type === "rich_text");
    if (field) {
      state.values[field.id] = pending.text;
      state.sources[field.id] = "đoạn đang chọn";
      state.showAll = true;
      toast(`Đã đưa đoạn chọn vào “${field.label}”`);
    }
  } else if (pending.kind === "link" && pending.linkUrl) {
    const field = state.schema.fields.find((f) => f.type === "url");
    if (field) {
      state.values[field.id] = pending.linkUrl;
      state.sources[field.id] = "link chuột phải";
    }
  }
  render();
}

chrome.storage.session.onChanged.addListener((changes) => {
  if (changes.pending?.newValue && state.view === "main") takePending();
});

/* ---------------------------------------------------------------- images */

const targetOf = (key) => state.schema?.imageTargets.find((t) => t.key === key) ?? null;
const targetLabel = (key) => targetOf(key)?.label ?? "ảnh";

function addImages(targetKey, images) {
  const target = targetOf(targetKey);
  if (!target) return toast("Gallery này không có chỗ nào để đặt ảnh.");
  let list = state.images[targetKey] ?? [];
  for (const image of images) {
    if (image.src && list.some((item) => item.src === image.src)) continue;
    if (target.max === 1) list = [toItem(image)];
    else if (list.length < target.max) list = [...list, toItem(image)];
    else {
      toast(`“${target.label}” giữ tối đa ${target.max} ảnh.`);
      break;
    }
  }
  state.images[targetKey] = list;
  renderImages();
  renderHero();
}

function removeImage(targetKey, id) {
  state.images[targetKey] = (state.images[targetKey] ?? []).filter((item) => item.id !== id);
  renderImages();
  renderHero();
}

function previewSrc(item) {
  if (item.blob) return (item.previewUrl ??= URL.createObjectURL(item.blob));
  return item.src;
}

/** Shows a picture the page's server refuses to hotlink, by fetching it ourselves. */
async function repairPreview(img, item) {
  if (img.dataset.repaired) return img.closest(".cand")?.classList.add("broken");
  img.dataset.repaired = "1";
  const blob = await fetchImageBlob(item.src).catch(() => null);
  if (blob) {
    item.blob = blob;
    img.src = previewSrc(item);
  } else {
    img.closest(".cand")?.classList.add("broken");
  }
}

async function fetchImageBlob(src) {
  if (src.startsWith("blob:")) {
    const answer = await toPage({ type: "read-blob", url: src });
    if (!answer?.ok) throw new Error("blob");
    return await (await fetch(answer.dataUrl)).blob();
  }
  const response = await fetch(src, { credentials: "include" });
  if (!response.ok) throw new Error(String(response.status));
  const blob = await response.blob();
  if (blob.type && !blob.type.startsWith("image/") && blob.type !== "application/octet-stream") throw new Error("not an image");
  return blob;
}

/** Smaller than the send limit and no longer than 2560 px; GIFs and small pictures untouched. */
async function shrink(blob) {
  if (blob.type === "image/gif" && blob.size <= MAX_SEND_BYTES) return blob;
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    return blob;
  }
  const okType = /^image\/(jpeg|png|webp)$/.test(blob.type);
  for (const [edge, quality] of [[MAX_EDGE, 0.9], [1920, 0.85], [1440, 0.8]]) {
    const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && okType && blob.size <= MAX_SEND_BYTES) return blob;
    const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const out = await canvas.convertToBlob({ type: "image/webp", quality });
    if (out.size <= MAX_SEND_BYTES) return out;
  }
  return blob;
}

function fileNameFor(item, blob) {
  const extension = (blob?.type ?? "image/webp").split("/")[1]?.replace("jpeg", "jpg").replace("svg+xml", "svg") ?? "webp";
  let base = "clip";
  try {
    if (item.src && !item.src.startsWith("data:") && !item.src.startsWith("blob:")) {
      base = decodeURIComponent(new URL(item.src).pathname.split("/").pop() || "clip").replace(/\.[a-z0-9]+$/i, "");
    }
  } catch {
    /* keep the plain name */
  }
  return `${base.slice(0, 80) || "clip"}.${extension}`;
}

async function uploadImage(target, item) {
  if (target.kind === "url") {
    if (!/^https?:\/\//.test(item.src ?? "")) throw new Error(`“${target.label}” chỉ nhận link ảnh, không nhận ảnh chụp vùng.`);
    return { kind: "external", url: item.src, name: fileNameFor(item, null) };
  }
  let blob = item.blob;
  if (!blob && item.src) blob = await fetchImageBlob(item.src).catch(() => null);
  const form = new FormData();
  form.set("target", target.key);
  if (blob) {
    const small = await shrink(blob);
    form.set("file", small, fileNameFor(item, small));
  } else if (/^https?:\/\//.test(item.src ?? "")) {
    // The extension could not read it; Hallery's server tries, saying it comes from the page.
    form.set("url", item.src);
    form.set("referer", state.page?.url ?? "");
  } else {
    throw new Error("Không đọc được một ảnh.");
  }
  const answer = await api(`/api/clip/${state.galleryId}/images`, { method: "POST", body: form });
  return answer.handle;
}

async function captureRegion(rect) {
  const dataUrl = await chrome.tabs.captureVisibleTab(state.tab.windowId, { format: "png" });
  const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
  // The shot is in device pixels; the rectangle in CSS pixels of the page's viewport.
  const scale = bitmap.width / rect.vw;
  const sx = Math.round(rect.x * scale);
  const sy = Math.round(rect.y * scale);
  const sw = Math.round(rect.w * scale);
  const sh = Math.round(rect.h * scale);
  const canvas = new OffscreenCanvas(sw, sh);
  canvas.getContext("2d").drawImage(bitmap, sx, sy, sw, sh, 0, 0, sw, sh);
  return { blob: await canvas.convertToBlob({ type: "image/png" }), w: sw, h: sh };
}

/* ---------------------------------------------------------------- picking on the page */

async function startPick(field) {
  if (state.pageProblem) return toast("Không chọn được trên trang này.");
  if (state.picking?.kind === "field" && state.picking.fieldId === field.id) return stopPicking();
  state.picking = { kind: "field", fieldId: field.id };
  render();
  try {
    await toPage({ type: "pick-start", label: field.label, wants: pickKindFor(field.type) });
  } catch {
    state.picking = null;
    render();
    toast("Trang đã đổi — bấm ⟳ để đọc lại.");
  }
}

async function startImagePick() {
  if (state.pageProblem) return toast("Không chọn được trên trang này.");
  if (!state.activeTarget) return toast("Gallery này không có chỗ nào để đặt ảnh.");
  state.picking = { kind: "images", target: state.activeTarget };
  state.pickedThisRound = [];
  render();
  await toPage({ type: "images-start", label: targetLabel(state.activeTarget) }).catch(() => undefined);
}

async function startRegion() {
  if (state.pageProblem) return toast("Không chụp được trang này.");
  if (!state.activeTarget) return toast("Gallery này không có chỗ nào để đặt ảnh.");
  state.picking = { kind: "region", target: state.activeTarget };
  render();
  await toPage({ type: "region-start", label: targetLabel(state.activeTarget) }).catch(() => undefined);
}

async function stopPicking() {
  state.picking = null;
  render();
  await toPage({ type: "session-end" }).catch(() => undefined);
}

chrome.runtime.onMessage.addListener((message, sender) => {
  if (sender.tab?.id !== state.tab?.id || !state.schema) return;
  const picking = state.picking;
  switch (message.type) {
    case "pick-result": {
      if (picking?.kind !== "field") return;
      const field = state.schema.fields.find((f) => f.id === picking.fieldId);
      state.picking = null;
      if (!field) return render();
      const value = valueFromPick(field, message.info);
      if (isEmpty(value)) {
        toast(`Phần vừa chọn không có ${field.type === "date" ? "ngày" : field.type === "number" ? "số" : field.type === "url" ? "link" : "nội dung"} nào.`);
        return render();
      }
      state.values[field.id] = value;
      state.sources[field.id] = "đã nhớ cho trang này";
      saveRule(state.page.host, state.galleryId, field.id, { selector: message.info.selector });
      render();
      toast(`Đã lấy “${field.label}” — lần sau trên ${state.page.host} sẽ tự lấy chỗ này.`);
      return;
    }
    case "pick-cancel":
      state.picking = null;
      return render();
    case "image-picked":
      if (picking?.kind !== "images") return;
      state.pickedThisRound.push(message.image);
      addImages(picking.target, [message.image]);
      return;
    case "image-unpicked": {
      if (picking?.kind !== "images") return;
      state.pickedThisRound = state.pickedThisRound.filter((image) => image.src !== message.src);
      const item = (state.images[picking.target] ?? []).find((i) => i.src === message.src);
      if (item) removeImage(picking.target, item.id);
      return;
    }
    case "images-done": {
      if (picking?.kind !== "images") return;
      const selectors = state.pickedThisRound.map((image) => image.selector).filter(Boolean);
      if (selectors.length) saveRule(state.page.host, state.galleryId, `img:${picking.target}`, { images: selectors });
      state.picking = null;
      return render();
    }
    case "region-result": {
      if (picking?.kind !== "region") return;
      state.picking = null;
      captureRegion(message.rect).then(
        ({ blob, w, h: height }) => addImages(picking.target, [{ blob, w, h: height, from: "chụp vùng" }]),
        () => toast("Không chụp được màn hình trang này."),
      );
      return render();
    }
    case "region-cancel":
      state.picking = null;
      return render();
  }
});

/* ---------------------------------------------------------------- saving */

function cleanedValues() {
  const out = {};
  for (const field of state.schema.fields) {
    const value = state.values[field.id];
    if (field.type === "checkbox") {
      if (value === true) out[field.id] = true;
      continue;
    }
    if (isEmpty(value)) continue;
    out[field.id] = Array.isArray(value) ? value : String(value).trim();
  }
  return out;
}

async function runLimited(jobs, limit, onDone) {
  let next = 0;
  let done = 0;
  const workers = Array.from({ length: Math.min(limit, jobs.length) }, async () => {
    while (next < jobs.length) {
      const job = jobs[next++];
      await job();
      onDone(++done);
    }
  });
  await Promise.all(workers);
}

async function save() {
  if (state.busy || !state.schema) return;
  const missing = state.schema.fields.find((f) => f.required && isEmpty(state.values[f.id]) && f.type !== "checkbox");
  if (missing) {
    state.error = `“${missing.label}” là bắt buộc.`;
    state.showAll = true;
    render();
    document.querySelector(`[data-field="${CSS.escape(missing.id)}"] input, [data-field="${CSS.escape(missing.id)}"] textarea`)?.focus();
    return;
  }

  state.error = null;
  const images = {};
  const jobs = [];
  for (const target of state.schema.imageTargets) {
    const items = (state.images[target.key] ?? []).slice(0, target.max);
    if (!items.length) continue;
    images[target.key] = new Array(items.length).fill(null);
    items.forEach((item, index) =>
      jobs.push(async () => {
        images[target.key][index] = await uploadImage(target, item);
      }),
    );
  }

  try {
    if (jobs.length) {
      state.busy = `Đang tải ảnh 0/${jobs.length}…`;
      renderFoot();
      await runLimited(jobs, UPLOAD_PARALLEL, (count) => {
        state.busy = `Đang tải ảnh ${count}/${jobs.length}…`;
        renderFoot();
      });
    }
    state.busy = "Đang tạo item…";
    renderFoot();
    for (const key of Object.keys(images)) images[key] = images[key].filter(Boolean);
    const result = await api(`/api/clip/${state.galleryId}/items`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ values: cleanedValues(), images }),
    });
    state.result = result;
    state.view = "done";
    state.busy = null;
    const byHost = await store.get("hostGallery", {});
    if (state.page?.host) byHost[state.page.host] = state.galleryId;
    await store.set("hostGallery", byHost);
    await store.set("lastGallery", state.galleryId);
    render();
  } catch (error) {
    state.busy = null;
    state.error = error.status === 401 ? "Phiên đăng nhập Hallery đã hết — đăng nhập lại rồi bấm Lưu." : error.message;
    renderFoot();
  }
}

/* ---------------------------------------------------------------- rendering */

const app = document.getElementById("app");

function render() {
  app.replaceChildren();
  if (state.view === "settings") return app.append(renderTop(true), renderSettings());
  app.append(renderTop(false));
  if (state.view === "loading") return app.append(h("div", { class: "center" }, h("div", {}, h("div", { class: "spinner" }), h("p", { style: "margin-top:12px" }, "Đang đọc trang…"))));
  if (state.view === "login") return app.append(renderLogin());
  if (state.view === "error") return app.append(renderError());
  if (state.view === "done") return app.append(renderDone());
  app.append(renderMain(), h("div", { class: "foot", id: "foot" }));
  renderFoot();
}

function renderTop(inSettings) {
  const top = h("header", { class: "top" });
  if (inSettings) {
    top.append(
      h("button", { class: "icon-btn", title: "Quay lại", onclick: () => load({ keepGallery: true }) }, icon("back")),
      h("div", { class: "brand", style: "flex:1" }, "Cài đặt"),
    );
    return top;
  }
  top.append(h("div", { class: "brand" }, h("img", { src: "icons/32.png", alt: "" })));
  if (state.galleries.length && (state.view === "main" || state.view === "loading" || state.view === "done")) {
    const select = h("select", {
      title: "Lưu vào gallery",
      onchange: async (event) => {
        state.galleryId = event.target.value;
        await store.set("lastGallery", state.galleryId);
        await loadGallery();
      },
    });
    const byWorkspace = new Map();
    for (const gallery of state.galleries) {
      if (!byWorkspace.has(gallery.workspace)) byWorkspace.set(gallery.workspace, []);
      byWorkspace.get(gallery.workspace).push(gallery);
    }
    for (const [workspace, list] of byWorkspace) {
      const group = h("optgroup", { label: workspace });
      const children = new Map();
      for (const g of list) if (g.parentId) children.set(g.parentId, [...(children.get(g.parentId) ?? []), g]);
      const ordered = [];
      const visit = (g, depth) => {
        ordered.push({ g, depth });
        for (const child of children.get(g.id) ?? []) visit(child, depth + 1);
      };
      for (const g of list) if (!g.parentId || !list.some((p) => p.id === g.parentId)) visit(g, 0);
      for (const { g, depth } of ordered) {
        const label = `${"   ".repeat(depth)}${depth ? "↳ " : ""}${g.icon && !/^https?:/.test(g.icon) ? `${g.icon} ` : ""}${g.name}${g.source === "native" ? " · Hallery" : ""}${g.hidden ? " (liên kết)" : ""}`;
        group.append(h("option", { value: g.id, selected: g.id === state.galleryId }, label));
      }
      select.append(group);
    }
    top.append(h("div", { class: "gallery-pick" }, select));
  } else {
    top.append(h("div", { class: "brand", style: "flex:1" }, "Hallery Clipper"));
  }
  top.append(
    h("button", { class: "icon-btn", title: "Đọc lại trang", onclick: () => load({ keepGallery: true }) }, icon("refresh")),
    h("button", { class: "icon-btn", title: "Cài đặt", onclick: () => { state.view = "settings"; render(); } }, icon("gear")),
  );
  return top;
}

function renderLogin() {
  return h(
    "div",
    { class: "center" },
    h(
      "div",
      {},
      h("img", { src: "icons/48.png", alt: "", style: "margin:0 auto;border-radius:12px" }),
      h("h2", {}, "Đăng nhập Hallery"),
      h("p", {}, state.loadError && state.loadError !== "Cần đăng nhập Hallery." ? state.loadError : `Tiện ích dùng chung phiên đăng nhập với Hallery (${state.server}). Đăng nhập trong một tab, rồi quay lại đây.`),
      h(
        "div",
        { class: "row" },
        h("button", { class: "primary", onclick: () => chrome.tabs.create({ url: `${state.server}/login` }) }, "Mở trang đăng nhập"),
        h("button", { class: "secondary", onclick: () => load() }, "Thử lại"),
      ),
      h("p", { style: "margin-top:14px;font-size:12px" }, "Hallery chạy ở địa chỉ khác? ", h("button", { class: "link-btn", onclick: () => { state.view = "settings"; render(); } }, "Đổi địa chỉ")),
    ),
  );
}

function renderError() {
  return h(
    "div",
    { class: "center" },
    h(
      "div",
      {},
      h("h2", {}, "Chưa dùng được"),
      h("p", {}, state.loadError ?? "Có lỗi xảy ra."),
      h(
        "div",
        { class: "row" },
        h("button", { class: "primary", onclick: () => load() }, "Thử lại"),
        h("button", { class: "secondary", onclick: () => { state.view = "settings"; render(); } }, "Cài đặt"),
      ),
    ),
  );
}

function renderDone() {
  const gallery = state.galleries.find((g) => g.id === state.galleryId);
  const result = state.result;
  return h(
    "div",
    { class: "center" },
    h(
      "div",
      {},
      h("div", { class: "done-mark", html: ICON.check }),
      h("h2", {}, "Đã lưu"),
      h("p", {}, `“${state.values[state.schema.fields.find((f) => f.type === "title")?.id] ?? "Item mới"}” đã vào ${gallery?.name ?? "gallery"}.`),
      ...(result.warnings ?? []).map((w) => h("div", { class: "notice warn", style: "margin-bottom:12px" }, w)),
      h(
        "div",
        { class: "row" },
        h("button", { class: "primary", onclick: () => chrome.tabs.create({ url: state.server + result.halleryUrl }) }, "Mở trong Hallery"),
        result.notionUrl ? h("button", { class: "secondary", onclick: () => chrome.tabs.create({ url: result.notionUrl }) }, "Mở Notion") : null,
      ),
      h("p", { style: "margin-top:14px" }, h("button", { class: "link-btn", onclick: () => load({ keepGallery: true }) }, "Lưu trang khác / lưu lại")),
    ),
  );
}

function renderMain() {
  const main = h("main", {});
  if (state.picking) main.append(renderPickingBanner());
  if (state.stale) {
    main.append(
      h("div", { class: "notice info" }, h("div", { class: "grow" }, "Tab đã chuyển sang trang khác."), h("button", { onclick: () => load({ keepGallery: true }) }, "Đọc trang mới")),
    );
  }
  if (state.pageProblem) main.append(h("div", { class: "notice warn" }, state.pageProblem));
  if (state.saved.length) {
    const first = state.saved[0];
    main.append(
      h(
        "div",
        { class: "notice info" },
        h("div", { class: "grow" }, h("b", {}, "Trang này đã có trong gallery: "), first.title, state.saved.length > 1 ? ` (+${state.saved.length - 1})` : ""),
        h("button", { onclick: () => chrome.tabs.create({ url: `${state.server}/galleries/${state.galleryId}/items/${first.pageId}` }) }, "Mở"),
      ),
    );
  }
  main.append(h("section", { class: "card hero", id: "hero" }), renderFields(), h("section", { class: "card", id: "images" }));
  queueMicrotask(() => {
    renderHero();
    renderImages();
  });
  return main;
}

function renderPickingBanner() {
  const p = state.picking;
  const text =
    p.kind === "field"
      ? `Bấm vào phần trên trang cho “${state.schema.fields.find((f) => f.id === p.fieldId)?.label}” · ↑ chọn khung lớn hơn`
      : p.kind === "images"
        ? `Bấm các ảnh trên trang để thêm vào “${targetLabel(p.target)}”`
        : `Kéo trên trang để chụp một vùng cho “${targetLabel(p.target)}”`;
  return h("div", { class: "picking-banner" }, h("span", { class: "pulse" }), h("div", { class: "grow" }, text), h("button", { onclick: stopPicking }, p.kind === "images" ? "Xong" : "Huỷ"));
}

function renderHero() {
  const hero = document.getElementById("hero");
  if (!hero) return;
  const titleField = state.schema.fields.find((f) => f.type === "title");
  const coverKey = state.schema.defaultImageTarget;
  const coverItem = coverKey ? state.images[coverKey]?.[0] : null;
  const cover = h("div", { class: "hero-cover" });
  if (coverItem) {
    const img = h("img", { src: previewSrc(coverItem), alt: "", referrerpolicy: "no-referrer" });
    img.addEventListener("error", () => repairPreview(img, coverItem));
    cover.append(img, h("span", { class: "tag" }, targetLabel(coverKey)));
  } else {
    cover.append(h("span", { class: "hint" }, coverKey ? "Chưa có ảnh — chọn ảnh ở dưới" : "Gallery này không có chỗ đặt ảnh"));
  }
  const body = h("div", { class: "hero-body" });
  const page = state.page;
  if (page) {
    body.append(
      h(
        "div",
        { class: "site-line" },
        page.favicon ? h("img", { src: page.favicon, alt: "", onerror: (e) => e.target.remove() }) : null,
        h("span", {}, [page.siteName || page.host, page.published ? ` · ${page.published}` : ""].join("")),
      ),
    );
  }
  if (titleField) {
    const input = h("textarea", {
      class: "title-input",
      rows: 1,
      placeholder: "Tiêu đề",
      value: state.values[titleField.id] ?? "",
      oninput: (event) => {
        state.values[titleField.id] = event.target.value;
        autosize(event.target);
      },
    });
    body.append(input);
    queueMicrotask(() => autosize(input));
  }
  hero.replaceChildren(cover, body);
}

function autosize(el) {
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

const TYPE_ICON = {
  rich_text: "M4 7h16M4 12h16M4 17h10",
  number: "M9 4 7 20M17 4l-2 16M4 9h17M3 15h17",
  url: "M10 14a4 4 0 0 0 6 .5l3-3a4 4 0 0 0-5.7-5.7l-1.6 1.6M14 10a4 4 0 0 0-6-.5l-3 3a4 4 0 0 0 5.7 5.7l1.6-1.6",
  date: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4",
  select: "M8 10l4 4 4-4M4 4h16v16H4z",
  status: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2",
  multi_select: "M4 6h10M4 12h16M4 18h12",
  checkbox: "M4 4h16v16H4zM8 12l3 3 5-6",
  email: "M4 6h16v12H4zM4 7l8 6 8-6",
  phone_number: "M5 4h4l2 5-3 2a11 11 0 0 0 5 5l2-3 5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2",
};

function renderFields() {
  const card = h("section", { class: "card fields", id: "fields" });
  const fields = state.schema.fields.filter((f) => f.type !== "title");
  const filled = fields.filter((f) => !isEmpty(state.values[f.id]) || f.required || state.values[f.id] === false);
  const empty = fields.filter((f) => !filled.includes(f));
  const shown = state.showAll ? fields : filled;
  for (const field of shown) card.append(renderField(field));
  if (!state.showAll && empty.length) {
    card.append(h("button", { class: "more-btn", onclick: () => { state.showAll = true; rerenderFields(); } }, `＋ ${empty.length} trường trống: ${empty.slice(0, 4).map((f) => f.label).join(", ")}${empty.length > 4 ? "…" : ""}`));
  } else if (state.showAll && empty.length) {
    card.append(h("button", { class: "more-btn", onclick: () => { state.showAll = false; rerenderFields(); } }, "Ẩn trường trống"));
  }
  if (fields.length === 0) card.append(h("div", { class: "field", style: "color:var(--muted)" }, "Gallery này chỉ có tiêu đề."));
  return card;
}

function rerenderFields() {
  document.getElementById("fields")?.replaceWith(renderFields());
}

function rerenderField(field) {
  document.querySelector(`[data-field="${CSS.escape(field.id)}"]`)?.replaceWith(renderField(field));
}

function setValue(field, value, { rerender = false } = {}) {
  state.values[field.id] = value;
  delete state.sources[field.id];
  if (rerender) rerenderField(field);
  else document.querySelector(`[data-field="${CSS.escape(field.id)}"] .source`)?.remove();
}

function renderField(field) {
  const source = state.sources[field.id];
  const picking = state.picking?.kind === "field" && state.picking.fieldId === field.id;
  const head = h(
    "div",
    { class: "field-head" },
    TYPE_ICON[field.type]
      ? h("span", { class: "field-type", html: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${TYPE_ICON[field.type]}"/></svg>` })
      : null,
    h("span", { class: "field-label", title: field.name }, field.label, field.required ? h("span", { class: "req" }, "*") : null),
    source ? h("span", { class: `source${source.startsWith("đã nhớ") ? " remembered" : ""}`, title: `Lấy từ: ${source}` }, source) : null,
    h("span", { class: "spacer" }),
    field.type !== "checkbox"
      ? h("button", { class: `icon-btn pick-btn${picking ? " on" : ""}`, title: "Chọn trên trang (nhớ cho trang web này)", onclick: () => startPick(field) }, icon("target"))
      : null,
  );
  return h("div", { class: "field", "data-field": field.id }, head, renderControl(field), renderSuggestions(field));
}

function renderControl(field) {
  const value = state.values[field.id];
  switch (field.type) {
    case "rich_text": {
      const area = h("textarea", { class: "textarea", rows: 1, value: value ?? "", oninput: (e) => { setValue(field, e.target.value); autosize(e.target); } });
      queueMicrotask(() => autosize(area));
      return area;
    }
    case "number":
      return h("input", { class: "input", inputmode: "decimal", value: value ?? "", oninput: (e) => setValue(field, e.target.value) });
    case "url":
    case "email":
    case "phone_number":
      return h("input", { class: "input", type: field.type === "url" ? "url" : field.type === "email" ? "email" : "tel", value: value ?? "", oninput: (e) => setValue(field, e.target.value) });
    case "date":
      return h("input", { class: "input", type: "date", value: value ?? "", oninput: (e) => setValue(field, e.target.value) });
    case "checkbox":
      return h("label", { class: "switch" }, h("input", { type: "checkbox", checked: value === true, onchange: (e) => setValue(field, e.target.checked, { rerender: true }) }), value === true ? "Có" : "Không");
    case "status": {
      const select = h("select", { class: "select", onchange: (e) => setValue(field, e.target.value || null) }, h("option", { value: "" }, "—"));
      for (const option of field.options ?? []) select.append(h("option", { value: option, selected: option === value }, option));
      return select;
    }
    case "select": {
      const listId = `dl-${field.id}`;
      const wrap = h("div", {});
      const isNew = value && !(field.options ?? []).includes(value);
      const input = h("input", {
        class: "input",
        list: listId,
        value: value ?? "",
        placeholder: field.options?.length ? "Chọn hoặc gõ…" : "Gõ một lựa chọn…",
        oninput: (e) => {
          setValue(field, e.target.value);
          badge.classList.toggle("hidden", !e.target.value || (field.options ?? []).includes(e.target.value));
        },
      });
      const datalist = h("datalist", { id: listId }, (field.options ?? []).map((o) => h("option", { value: o })));
      const badge = h("div", { class: `new-badge${isNew ? "" : " hidden"}` }, "Lựa chọn mới — sẽ được thêm vào property khi lưu.");
      wrap.append(input, datalist, badge);
      return wrap;
    }
    case "multi_select":
      return renderChips(field);
    default:
      return h("input", { class: "input", value: value ?? "", oninput: (e) => setValue(field, e.target.value) });
  }
}

function renderChips(field) {
  const value = Array.isArray(state.values[field.id]) ? state.values[field.id] : [];
  const listId = `dl-${field.id}`;
  const box = h("div", { class: "chips" });
  for (const item of value) {
    const isNew = !(field.options ?? []).includes(item);
    box.append(
      h(
        "span",
        { class: `chip${isNew ? " new" : ""}`, title: isNew ? "Lựa chọn mới" : item },
        h("span", {}, item),
        h("button", { title: "Bỏ", onclick: () => setValue(field, value.filter((v) => v !== item), { rerender: true }) }, "×"),
      ),
    );
  }
  const add = (raw) => {
    const name = raw.replace(/,/g, " ").trim();
    if (!name) return;
    const match = (field.options ?? []).find((o) => normalize(o) === normalize(name)) ?? name;
    if (!value.includes(match)) setValue(field, [...value, match], { rerender: true });
    document.querySelector(`[data-field="${CSS.escape(field.id)}"] .chips input`)?.focus();
  };
  const input = h("input", {
    list: listId,
    placeholder: value.length ? "" : "Thêm…",
    onkeydown: (e) => {
      if (e.key === "Enter" || e.key === ",") {
        e.preventDefault();
        add(e.target.value);
      } else if (e.key === "Backspace" && !e.target.value && value.length) {
        setValue(field, value.slice(0, -1), { rerender: true });
        document.querySelector(`[data-field="${CSS.escape(field.id)}"] .chips input`)?.focus();
      }
    },
    onchange: (e) => {
      if ((field.options ?? []).includes(e.target.value)) add(e.target.value);
    },
  });
  box.append(input, h("datalist", { id: listId }, (field.options ?? []).filter((o) => !value.includes(o)).map((o) => h("option", { value: o }))));
  box.addEventListener("click", (e) => e.target === box && input.focus());
  return box;
}

function renderSuggestions(field) {
  const list = (state.suggestions[field.id] ?? []).filter((s) => !(state.values[field.id] ?? []).includes?.(s));
  if (field.type !== "multi_select" || list.length === 0) return null;
  return h(
    "div",
    { class: "suggest" },
    h("span", { class: "lead" }, "Tag trên trang:"),
    list.slice(0, 14).map((s) =>
      h("button", { title: "Thêm (tạo lựa chọn mới)", onclick: () => setValue(field, [...(state.values[field.id] ?? []), s], { rerender: true }) }, `+ ${s}`),
    ),
  );
}

function renderImages() {
  const section = document.getElementById("images");
  if (!section) return;
  const targets = state.schema.imageTargets;
  const head = h(
    "div",
    { class: "section-head" },
    h("h3", {}, "Ảnh"),
    h("span", { class: "muted" }, "· bấm ảnh để thêm vào ô đang chọn"),
  );
  const pickingImages = state.picking?.kind === "images";
  const tools = h(
    "div",
    { class: "tools" },
    h("button", { class: `tool-btn${pickingImages ? " on" : ""}`, onclick: () => (pickingImages ? stopPicking() : startImagePick()) }, icon("target"), pickingImages ? "Xong chọn" : "Chọn trên trang"),
    h("button", { class: "tool-btn", onclick: startRegion }, icon("crop"), "Chụp vùng"),
  );
  const list = h("div", { class: "targets" });
  for (const target of targets) list.append(renderTarget(target));

  const used = new Map();
  for (const [key, items] of Object.entries(state.images)) for (const item of items) if (item.src) used.set(item.src, targetLabel(key));
  const candidates = (state.page?.images ?? []).slice(0, 60);
  const grid = h("div", { class: "candidates" });
  for (const image of candidates) {
    const item = { src: image.src, blob: null };
    const img = h("img", { src: image.src, alt: image.alt ?? "", loading: "lazy", referrerpolicy: "no-referrer" });
    img.addEventListener("error", () => repairPreview(img, item));
    const cand = h(
      "button",
      {
        class: "cand",
        title: `${image.from}${image.w ? ` · ${image.w}×${image.h}` : ""}\n${image.src}`,
        draggable: true,
        onclick: () => addImages(state.activeTarget, [{ ...image, blob: item.blob }]),
        ondragstart: (e) => e.dataTransfer.setData("application/x-hallery-image", JSON.stringify(image)),
      },
      img,
      image.w ? h("span", { class: "dim" }, `${image.w}×${image.h}`) : null,
      used.has(image.src) ? h("span", { class: "used" }, used.get(image.src)) : null,
    );
    grid.append(cand);
  }
  section.replaceChildren(
    head,
    tools,
    targets.length ? list : h("div", { class: "notice warn", style: "margin:0 12px 10px" }, "Gallery này chưa có chỗ chứa ảnh (ảnh bìa, property Files hay Ảnh preview)."),
    h("div", { class: "candidates-head" }, `Ảnh trên trang · ${candidates.length}`, h("span", { class: "spacer" }), h("span", {}, "kéo thả / dán ", h("kbd", {}, "Ctrl V"))),
    candidates.length ? grid : h("div", { style: "padding:0 12px 12px;color:var(--faint);font-size:12px" }, "Không thấy ảnh nào đủ lớn trên trang."),
  );
}

function renderTarget(target) {
  const items = state.images[target.key] ?? [];
  const active = state.activeTarget === target.key;
  const thumbs = h("div", { class: "thumbs", "data-empty": active ? "Bấm ảnh bên dưới, chọn trên trang hoặc kéo thả vào đây" : "Trống" });
  for (const item of items) {
    const img = h("img", { src: previewSrc(item), alt: "", referrerpolicy: "no-referrer" });
    img.addEventListener("error", () => repairPreview(img, item));
    thumbs.append(
      h(
        "div",
        {
          class: `thumb${target.kind === "cover" || target.kind === "content" ? " wide" : ""}`,
          title: item.from,
          draggable: true,
          ondragstart: (e) => e.dataTransfer.setData("application/x-hallery-move", JSON.stringify({ from: target.key, id: item.id })),
        },
        img,
        h("button", { class: "x", title: "Bỏ ảnh", onclick: () => removeImage(target.key, item.id) }, "×"),
      ),
    );
  }
  const box = h(
    "div",
    {
      class: `target${active ? " active" : ""}`,
      ondragover: (e) => {
        e.preventDefault();
        box.classList.add("drop");
      },
      ondragleave: () => box.classList.remove("drop"),
      ondrop: (e) => {
        e.preventDefault();
        box.classList.remove("drop");
        handleDrop(e.dataTransfer, target.key);
      },
    },
    h(
      "button",
      { class: "target-head", onclick: () => { state.activeTarget = target.key; renderImages(); } },
      h("span", { class: "dot" }),
      h("span", { class: "name", title: target.label }, target.label),
      h("span", { class: "count" }, target.max > 1 ? `${items.length}/${target.max}` : items.length ? "1 ảnh" : ""),
    ),
    thumbs,
  );
  return box;
}

function handleDrop(transfer, targetKey) {
  const move = transfer.getData("application/x-hallery-move");
  if (move) {
    const { from, id } = JSON.parse(move);
    const item = (state.images[from] ?? []).find((i) => i.id === id);
    if (!item || from === targetKey) return;
    state.images[from] = state.images[from].filter((i) => i.id !== id);
    return addImages(targetKey, [item]);
  }
  const ours = transfer.getData("application/x-hallery-image");
  if (ours) return addImages(targetKey, [JSON.parse(ours)]);
  const files = [...(transfer.files ?? [])].filter((f) => f.type.startsWith("image/"));
  if (files.length) return addImages(targetKey, files.map((blob) => ({ blob, from: "kéo thả" })));
  // A picture dragged straight off the page arrives as HTML or a link.
  const html = transfer.getData("text/html");
  const fromHtml = html ? new DOMParser().parseFromString(html, "text/html").querySelector("img")?.getAttribute("src") : null;
  const uri = fromHtml || transfer.getData("text/uri-list")?.split("\n").find((l) => l && !l.startsWith("#"));
  if (uri && /^(https?:|data:image)/.test(uri)) addImages(targetKey, [{ src: uri, from: "kéo thả" }]);
}

document.addEventListener("paste", (event) => {
  if (state.view !== "main" || !state.activeTarget) return;
  const files = [...(event.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
  if (!files.length) return;
  event.preventDefault();
  addImages(state.activeTarget, files.map((blob) => ({ blob, from: "dán" })));
  toast(`Đã dán ảnh vào “${targetLabel(state.activeTarget)}”`);
});

function renderFoot() {
  const foot = document.getElementById("foot");
  if (!foot) return;
  const status = state.busy
    ? h("div", { class: "status" }, state.busy)
    : state.error
      ? h("div", { class: "status error" }, state.error)
      : h("div", { class: "status" }, h("kbd", {}, "Ctrl"), " + ", h("kbd", {}, "Enter"), " để lưu");
  foot.replaceChildren(status, h("button", { class: "primary", disabled: Boolean(state.busy), onclick: save }, state.busy ? "Đang lưu…" : "Lưu vào Hallery"));
}

function renderSettings() {
  const input = h("input", { class: "input", type: "url", value: state.server, placeholder: DEFAULT_SERVER });
  const host = state.page?.host;
  return h(
    "div",
    { class: "sheet" },
    h(
      "div",
      { class: "card", style: "padding:12px" },
      h("label", {}, "Địa chỉ Hallery"),
      h("div", { class: "row" }, input, h("button", {
        class: "primary",
        onclick: async () => {
          const value = input.value.trim().replace(/\/+$/, "") || DEFAULT_SERVER;
          if (!/^https?:\/\//.test(value)) return toast("Địa chỉ phải bắt đầu bằng http:// hoặc https://");
          await store.set("server", value);
          state.server = value;
          load();
        },
      }, "Lưu")),
      h("p", { class: "help" }, "Ví dụ http://localhost:3000, địa chỉ LAN, hoặc bản Vercel. Tiện ích dùng phiên đăng nhập Hallery của trình duyệt này."),
      state.account ? h("p", { class: "help" }, `Đang đăng nhập: ${state.account.username ?? state.account.email}`) : null,
    ),
    host
      ? h(
          "div",
          { class: "card", style: "padding:12px" },
          h("label", {}, `Đã nhớ cho ${host}`),
          h("p", { class: "help", style: "margin:0 0 8px" }, "Các phần bạn chọn bằng nút 🎯 được nhớ theo trang web + gallery, và tự lấy lại lần sau."),
          h("button", {
            class: "secondary",
            onclick: async () => {
              const all = await store.get("rules", {});
              delete all[host];
              await store.set("rules", all);
              toast(`Đã quên mọi lựa chọn đã nhớ cho ${host}`);
            },
          }, "Quên hết cho trang web này"),
        )
      : null,
    h(
      "div",
      { class: "card", style: "padding:12px" },
      h("label", {}, "Phím tắt & mẹo"),
      h("p", { class: "help" }, h("kbd", {}, "Alt"), "+", h("kbd", {}, "Shift"), "+", h("kbd", {}, "S"), " mở panel · ", h("kbd", {}, "Ctrl"), "+", h("kbd", {}, "Enter"), " lưu · chuột phải vào ảnh → “Thêm ảnh này vào Hallery” · chuột phải đoạn chữ đang chọn → lưu vào ghi chú."),
    ),
  );
}

/* ---------------------------------------------------------------- tab changes */

chrome.tabs.onActivated.addListener(({ tabId }) => {
  if (state.view === "settings" || state.busy) return;
  if (state.picking) toPage({ type: "session-end" }).catch(() => undefined);
  state.picking = null;
  if (tabId !== state.tab?.id) load({ keepGallery: false });
});

chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (tabId !== state.tab?.id || !change.url || state.busy) return;
  if (hostOf(change.url) === state.page?.host && change.url === state.page?.url) return;
  state.tab = tab;
  if (state.view === "main") {
    state.stale = true;
    render();
  } else if (state.view === "done") {
    load({ keepGallery: true });
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && state.view === "main") {
    event.preventDefault();
    save();
  }
});

load();
