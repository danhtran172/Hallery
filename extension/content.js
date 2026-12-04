/*
 * Hallery Clipper — runs inside the page being saved. Injected on demand by the side panel
 * (never on every page load), it answers the panel's messages:
 *
 *   extract       → everything worth keeping about the page (title, images, author, tags…)
 *   pick-start    → lets the reader click a part of the page for one field
 *   images-start  → lets the reader click several pictures, one after another
 *   region-start  → lets the reader drag a rectangle to screenshot
 *   apply-rules   → re-reads the parts remembered for this site
 *   read-blob     → a blob: picture as a data URL (the panel cannot open the page's blobs)
 *
 * Results of the interactive modes go back as runtime messages, since they arrive later.
 */
(() => {
  if (window.__halleryClipper) return;
  window.__halleryClipper = true;

  const MAX_IMAGES = 80;
  const MIN_IMAGE_EDGE = 90;

  /* ------------------------------------------------------------------ helpers */

  const clean = (text) => (text ?? "").replace(/\s+/g, " ").trim();
  const meta = (...names) => {
    for (const name of names) {
      const el =
        document.querySelector(`meta[property="${name}"]`) ||
        document.querySelector(`meta[name="${name}"]`) ||
        document.querySelector(`meta[itemprop="${name}"]`);
      const value = clean(el?.getAttribute("content"));
      if (value) return value;
    }
    return "";
  };
  const metaAll = (...names) =>
    names.flatMap((name) =>
      [...document.querySelectorAll(`meta[property="${name}"], meta[name="${name}"]`)].map((el) => clean(el.content)),
    ).filter(Boolean);
  const text = (selector, root = document) => clean(root.querySelector(selector)?.textContent);
  const texts = (selector, root = document) =>
    [...root.querySelectorAll(selector)].map((el) => clean(el.textContent)).filter(Boolean);
  const absolute = (url) => {
    if (!url) return "";
    try {
      return new URL(url.trim(), location.href).href;
    } catch {
      return "";
    }
  };
  const unique = (list) => [...new Set(list.filter(Boolean))];

  /** Largest candidate of a srcset, by its w/x descriptor. */
  function largestFromSrcset(srcset) {
    if (!srcset) return "";
    let best = "";
    let bestSize = -1;
    for (const part of srcset.split(/,\s+(?=\S)/)) {
      const [url, descriptor = "1x"] = part.trim().split(/\s+/);
      const size = parseFloat(descriptor) * (descriptor.endsWith("w") ? 1 : 1000);
      if (size > bestSize) {
        best = url;
        bestSize = size;
      }
    }
    return absolute(best);
  }

  /* ------------------------------------------------------------------ JSON-LD */

  function jsonLd() {
    const out = [];
    const visit = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) return node.forEach(visit);
      if (node["@graph"]) visit(node["@graph"]);
      if (node["@type"]) out.push(node);
    };
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        visit(JSON.parse(script.textContent));
      } catch {
        /* a broken block on someone's page is not our problem */
      }
    }
    return out;
  }

  const typesOf = (node) => [].concat(node["@type"] ?? []).map(String);
  const PRIMARY_TYPES =
    /^(Product|Movie|TVSeries|TVEpisode|VideoGame|Game|SoftwareApplication|MobileApplication|Book|Recipe|Article|NewsArticle|BlogPosting|VideoObject|MusicAlbum|MusicRecording|Course|Event|Place|LocalBusiness|Restaurant|CreativeWork|ComicSeries|ComicIssue|Episode|WebPage)$/;

  function ldName(value) {
    if (!value) return "";
    if (typeof value === "string") return clean(value);
    if (Array.isArray(value)) return unique(value.map(ldName)).join(", ");
    return clean(value.name ?? value.alternateName ?? "");
  }
  function ldImages(value) {
    if (!value) return [];
    if (typeof value === "string") return [absolute(value)];
    if (Array.isArray(value)) return value.flatMap(ldImages);
    return [absolute(value.contentUrl ?? value.url ?? "")];
  }

  /* ------------------------------------------------------------------ dates, prices */

  const EN_MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  const pad = (n) => String(n).padStart(2, "0");
  const ymd = (y, m, d) =>
    y > 1800 && y < 2200 && m >= 1 && m <= 12 && d >= 1 && d <= 31 ? `${y}-${pad(m)}-${pad(d)}` : "";

  /** A calendar date out of whatever a page prints: ISO, "12 Oct, 2023", "12 thg 10, 2023", "12/10/2023". */
  function parseDate(raw) {
    const value = clean(raw);
    if (!value) return "";
    let m = value.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) return ymd(+m[1], +m[2], +m[3]);
    const lower = value.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d");
    m = lower.match(/(\d{1,2})\s*(?:thg|thang)\s*(\d{1,2})[,\s]+(?:nam\s*)?(\d{4})/);
    if (m) return ymd(+m[3], +m[2], +m[1]);
    m = lower.match(/ngay\s*(\d{1,2})\s*thang\s*(\d{1,2})\s*nam\s*(\d{4})/);
    if (m) return ymd(+m[3], +m[2], +m[1]);
    m = lower.match(/(\d{1,2})[./-](\d{1,2})[./-](\d{4})/);
    if (m) {
      // Day first, as Vietnam and most of the world write it — unless that cannot be a day.
      const [a, b] = [+m[1], +m[2]];
      return a > 12 || b <= 12 ? ymd(+m[3], b, a) : ymd(+m[3], a, b);
    }
    m = lower.match(/(\d{1,2})\s+([a-z]{3})[a-z]*\.?,?\s+(\d{4})/);
    if (m && EN_MONTHS.includes(m[2])) return ymd(+m[3], EN_MONTHS.indexOf(m[2]) + 1, +m[1]);
    m = lower.match(/([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/);
    if (m && EN_MONTHS.includes(m[1])) return ymd(+m[3], EN_MONTHS.indexOf(m[1]) + 1, +m[2]);
    m = lower.match(/^(\d{4})$/);
    if (m) return ymd(+m[1], 1, 1);
    return "";
  }

  /** A price as a number: "250.000₫", "$19.99", "1,299,000 VND", "19,99 €". */
  function parsePrice(raw) {
    const value = clean(raw);
    if (!value) return null;
    const currency =
      /₫|vnd|đ\b/i.test(value) ? "VND" : /\$|usd/i.test(value) ? "USD" : /€|eur/i.test(value) ? "EUR" : /¥|jpy|円/i.test(value) ? "JPY" : "";
    const digits = value.match(/\d[\d.,\s]*/)?.[0]?.replace(/\s/g, "") ?? "";
    if (!digits) return null;
    let number;
    if (currency === "VND" || /^\d{1,3}([.,]\d{3})+$/.test(digits)) {
      number = Number(digits.replace(/[.,]/g, ""));
    } else {
      const lastDot = digits.lastIndexOf(".");
      const lastComma = digits.lastIndexOf(",");
      const decimal = Math.max(lastDot, lastComma);
      number = decimal > -1 ? Number(digits.slice(0, decimal).replace(/[.,]/g, "") + "." + digits.slice(decimal + 1)) : Number(digits);
    }
    return Number.isFinite(number) ? { amount: number, currency, text: value } : null;
  }

  /** "PT1H23M", "1:23:45", "83 min" → minutes. */
  function parseDuration(raw) {
    const value = clean(raw);
    if (!value) return null;
    let m = value.match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/i);
    if (m) return (+m[1] || 0) * 1440 + (+m[2] || 0) * 60 + (+m[3] || 0) + Math.round((+m[4] || 0) / 60);
    m = value.match(/^(?:(\d+):)?(\d{1,2}):(\d{2})$/);
    if (m) return (+m[1] || 0) * 60 + +m[2] + Math.round(+m[3] / 60);
    m = value.match(/(\d+)\s*(?:h|giờ|hour)/i);
    const minutes = value.match(/(\d+)\s*(?:m|phút|min)/i);
    if (m || minutes) return (m ? +m[1] * 60 : 0) + (minutes ? +minutes[1] : 0);
    return null;
  }

  /* ------------------------------------------------------------------ images */

  function collectImages(seeded) {
    const found = new Map();
    const add = (src, info) => {
      const url = absolute(src);
      if (!url || /^(javascript|about):/i.test(url)) return;
      if (/\.svg(\?|$)/i.test(url) && (info.w ?? 0) < 200) return;
      // The same file is often linked as http and https, or protocol-relative.
      const key = url.replace(/^https?:/i, "");
      const existing = found.get(key);
      if (existing) {
        existing.score = Math.max(existing.score, info.score ?? 0);
        existing.w = Math.max(existing.w ?? 0, info.w ?? 0);
        existing.h = Math.max(existing.h ?? 0, info.h ?? 0);
        if (info.from && !existing.from.includes(info.from)) existing.from += ` · ${info.from}`;
        return;
      }
      found.set(key, { src: url, w: info.w ?? 0, h: info.h ?? 0, alt: info.alt ?? "", from: info.from ?? "", score: info.score ?? 0, selector: info.selector ?? "" });
    };

    for (const item of seeded) add(item.src, item);

    for (const src of metaAll("og:image:secure_url", "og:image", "og:image:url")) add(src, { from: "og:image", score: 1000 });
    for (const src of metaAll("twitter:image", "twitter:image:src")) add(src, { from: "twitter", score: 950 });
    const imageSrc = document.querySelector('link[rel="image_src"]')?.href;
    if (imageSrc) add(imageSrc, { from: "image_src", score: 900 });

    const viewportArea = innerWidth * innerHeight;
    const imgs = [...document.images].slice(0, 1500);
    for (const img of imgs) {
      const rect = img.getBoundingClientRect();
      const w = img.naturalWidth || Number(img.getAttribute("width")) || rect.width;
      const h = img.naturalHeight || Number(img.getAttribute("height")) || rect.height;
      const lazy =
        img.getAttribute("data-src") || img.getAttribute("data-original") || img.getAttribute("data-lazy-src") || img.getAttribute("data-url");
      const src = largestFromSrcset(img.getAttribute("data-srcset") || img.srcset) || img.currentSrc || img.src || lazy;
      if (!src || src.startsWith("data:image/gif") || src.startsWith("data:image/svg")) continue;
      if (w && h && (w < MIN_IMAGE_EDGE || h < MIN_IMAGE_EDGE)) continue;
      if (!w && !h && !lazy) continue;
      const visible = rect.width > 0 && rect.height > 0;
      const area = Math.min(rect.width * rect.height, viewportArea);
      add(lazy && /^data:/.test(src) ? lazy : src, {
        w,
        h,
        alt: clean(img.alt),
        from: "ảnh",
        score: (visible ? 100 : 0) + Math.min(400, (area / viewportArea) * 600) + Math.min(200, (w * h) / 20000),
        selector: cssPath(img),
      });
    }
    for (const video of document.querySelectorAll("video[poster]")) add(video.poster, { from: "video", score: 300 });

    // Pictures painted as a background: only on large boxes, and only the first few hundred.
    let scanned = 0;
    for (const el of document.querySelectorAll("div, a, section, figure, span, header, li")) {
      if (++scanned > 2500 || found.size > MAX_IMAGES * 2) break;
      const rect = el.getBoundingClientRect();
      if (rect.width < 150 || rect.height < 120) continue;
      const bg = getComputedStyle(el).backgroundImage;
      const m = bg && bg !== "none" ? bg.match(/url\(["']?(.+?)["']?\)/) : null;
      if (!m || m[1].startsWith("data:")) continue;
      add(m[1], { w: Math.round(rect.width), h: Math.round(rect.height), from: "nền", score: 80 + Math.min(200, (rect.width * rect.height) / 5000), selector: cssPath(el) });
    }

    return [...found.values()].sort((a, b) => b.score - a.score).slice(0, MAX_IMAGES);
  }

  /* ------------------------------------------------------------------ site recipes */

  /** Sites worth knowing by heart — what their pages hide from meta tags. */
  function siteRecipe() {
    const host = location.hostname.replace(/^www\./, "");
    if (host === "store.steampowered.com" && /\/app\/\d+/.test(location.pathname)) {
      const rows = [...document.querySelectorAll(".dev_row")];
      const rowText = (label) =>
        texts(".summary a, a", rows.find((row) => new RegExp(label, "i").test(text(".subtitle", row))) ?? document.createElement("div"));
      const shots = [...document.querySelectorAll(".highlight_screenshot_link")].map((a) => a.href)
        .concat([...document.querySelectorAll(".highlight_strip_screenshot img")].map((img) => img.src.replace(/\.116x65(\.\w+)/, ".1920x1080$1")));
      const reviewTip = document.querySelector("#userReviews .user_reviews_summary_row")?.getAttribute("data-tooltip-html") ?? "";
      const percent = reviewTip.match(/(\d{1,3})%/);
      return {
        site: "Steam",
        title: text("#appHubAppName") || text(".apphub_AppName"),
        description: text(".game_description_snippet"),
        author: unique(texts("#developers_list a")).join(", "),
        publisher: unique(rowText("publisher|nhà phát hành")).join(", "),
        published: parseDate(text(".release_date .date")),
        tags: unique(texts(".glance_tags a.app_tag").concat(texts('#genresAndManufacturer a[href*="/genre/"]'))),
        genres: unique(texts('#genresAndManufacturer a[href*="/genre/"]')),
        price: parsePrice(text(".game_purchase_action .discount_final_price") || text(".game_purchase_action .game_purchase_price")),
        rating: percent ? { value: Number(percent[1]), best: 100, text: text("#userReviews .game_review_summary") } : null,
        images: [
          { src: document.querySelector("img.game_header_image_full")?.src, from: "Steam header", score: 1200 },
          ...unique(shots).slice(0, 20).map((src, i) => ({ src, from: "Steam screenshot", score: 700 - i })),
        ],
        type: "Game",
      };
    }
    if ((host === "youtube.com" || host === "m.youtube.com") && location.pathname === "/watch") {
      const id = new URL(location.href).searchParams.get("v");
      return {
        site: "YouTube",
        title: text("ytd-watch-metadata h1") || text("h1.title"),
        author: text("ytd-watch-metadata ytd-channel-name a") || text("#owner #channel-name a"),
        description: clean(document.querySelector("ytd-watch-metadata #description-inline-expander yt-attributed-string, #description yt-formatted-string")?.textContent).slice(0, 2000),
        duration: parseDuration(text(".ytp-time-duration")),
        images: id
          ? [
              { src: `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`, from: "YouTube thumbnail", score: 1200, w: 1280, h: 720 },
              { src: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, from: "YouTube thumbnail", score: 600, w: 480, h: 360 },
            ]
          : [],
        canonical: id ? `https://www.youtube.com/watch?v=${id}` : "",
        type: "Video",
      };
    }
    return null;
  }

  /** Headings and "see more" links that sit inside tag lists. */
  const NOT_A_TAG = /^(genres?|tags?|categories|category|keywords|more|show (all|more)|see (all|more)|xem (thêm|tất cả)|thể loại|danh mục|từ khoá|từ khóa|\.\.\.\s*more|…\s*more|\+\s*\d+)$/i;

  /** Tag lists most sites print without marking them up: rel=tag, .tags a, #tags .tag … */
  function looseTags() {
    const selectors = [
      'a[rel~="tag"]',
      "#tags .tag .name",
      ".tags a",
      ".tag-list a",
      ".post-tags a",
      ".entry-tags a",
      ".article-tags a",
      '[class*="tags"] a[href*="tag"]',
      '[class*="genre"] a',
      'a[href*="/genre/"]',
      'a[href*="/tag/"]',
      'a[href*="/tags/"]',
    ];
    const out = [];
    for (const selector of selectors) {
      for (const el of document.querySelectorAll(selector)) {
        const value = clean(el.textContent).replace(/^#/, "");
        if (value && value.length <= 40 && !/^\d+$/.test(value) && !NOT_A_TAG.test(value)) out.push(value);
        if (out.length > 40) break;
      }
    }
    return unique(out).slice(0, 30);
  }

  /* ------------------------------------------------------------------ extract */

  function extract() {
    const ld = jsonLd();
    const primary = ld.find((node) => typesOf(node).some((t) => PRIMARY_TYPES.test(t) && t !== "WebPage")) ?? ld.find((n) => typesOf(n).includes("WebPage")) ?? {};
    const recipe = siteRecipe() ?? {};
    const siteName = recipe.site || meta("og:site_name", "application-name", "twitter:site").replace(/^@/, "") || location.hostname.replace(/^www\./, "");

    // A product's, film's or book's structured name is its clean name; an article's og:title
    // is usually the better headline.
    const thing = typesOf(primary).some((t) => !/Article|Posting|WebPage|WebSite/.test(t));
    const ldTitle = ldName(primary.name ?? primary.headline);
    let title =
      recipe.title || (thing && ldTitle) || meta("og:title", "twitter:title") || ldTitle || text("h1") || document.title;
    // "Article name | Site" → "Article name", when the tail is the site.
    const tail = title.match(/^(.{3,}?)\s+[|\-–—·:]\s+([^|\-–—·]+)$/);
    if (tail) {
      const end = tail[2].toLowerCase().replace(/[^a-z0-9]/g, "");
      const hostLabel = location.hostname.split(".").slice(-2)[0] ?? "";
      const names = [siteName, hostLabel].map((n) => n.toLowerCase().replace(/[^a-z0-9]/g, "")).filter((n) => n.length >= 3);
      if (names.some((n) => end.includes(n) || n.includes(end))) title = tail[1];
    }

    const canonical = absolute(recipe.canonical || document.querySelector('link[rel="canonical"]')?.href || meta("og:url")) || location.href;
    const description = recipe.description || meta("og:description", "description", "twitter:description") || clean(primary.description);

    const author =
      recipe.author ||
      ldName(primary.author ?? primary.creator ?? primary.director ?? primary.artist ?? primary.byArtist) ||
      meta("author", "article:author", "book:author", "twitter:creator").replace(/^@/, "") ||
      text('[rel="author"]') ||
      text('[itemprop="author"] [itemprop="name"]') ||
      text('[itemprop="author"]');
    const publisher = recipe.publisher || ldName(primary.publisher);

    const published =
      recipe.published ||
      parseDate(primary.datePublished ?? primary.releaseDate ?? primary.dateCreated ?? primary.startDate ?? primary.uploadDate ?? "") ||
      parseDate(meta("article:published_time", "og:release_date", "datePublished", "date", "dc.date", "pubdate", "video:release_date")) ||
      parseDate(document.querySelector("time[datetime]")?.getAttribute("datetime"));

    const keywords = meta("keywords", "news_keywords")
      .split(/[,;]/)
      .map(clean)
      .filter((k) => k && k.length <= 40);
    const ldTags = []
      .concat(primary.keywords ? String(primary.keywords).split(/[,;]/) : [])
      .concat(primary.genre ?? [])
      .concat(primary.applicationCategory ?? [])
      .map((t) => clean(String(t)))
      .filter(Boolean);
    const siteWords = [siteName, location.hostname.split(".").slice(-2)[0]].map((w) => (w ?? "").toLowerCase().replace(/\.\w+$/, ""));
    const tags = unique([...(recipe.tags ?? []), ...metaAll("article:tag", "video:tag", "book:tag"), ...ldTags, ...looseTags(), ...keywords])
      .filter((tag) => !siteWords.includes(tag.toLowerCase()))
      .slice(0, 40);

    const offers = [].concat(primary.offers ?? [])[0];
    const price =
      recipe.price ||
      (offers && (offers.price ?? offers.lowPrice) != null
        ? { amount: Number(offers.price ?? offers.lowPrice), currency: offers.priceCurrency ?? "", text: `${offers.price ?? offers.lowPrice} ${offers.priceCurrency ?? ""}`.trim() }
        : parsePrice(meta("product:price:amount", "og:price:amount") + " " + meta("product:price:currency", "og:price:currency")));

    const aggregate = primary.aggregateRating;
    const rating =
      recipe.rating ||
      (aggregate?.ratingValue != null
        ? { value: Number(aggregate.ratingValue), best: Number(aggregate.bestRating ?? 5), count: Number(aggregate.ratingCount ?? aggregate.reviewCount ?? 0) }
        : null);

    const duration = recipe.duration ?? parseDuration(primary.duration ?? meta("video:duration", "duration"));
    const ldPictures = [primary.image, primary.thumbnailUrl, ...ld.filter((n) => n !== primary).map((n) => n.image)].flatMap(ldImages);
    const images = collectImages([
      ...(recipe.images ?? []).filter((i) => i.src),
      ...ldPictures.map((src, i) => ({ src, from: "JSON-LD", score: 980 - i })),
    ]);
    const selection = clean(getSelection()?.toString()).slice(0, 4000);
    const favicon = absolute(document.querySelector('link[rel~="icon"]')?.getAttribute("href") || "/favicon.ico");

    return {
      url: location.href,
      canonical,
      host: location.hostname.replace(/^www\./, ""),
      title: clean(title),
      description: clean(description).slice(0, 4000),
      siteName,
      author: clean(author),
      publisher: clean(publisher),
      published,
      tags,
      genres: recipe.genres ?? [],
      price,
      rating,
      duration,
      type: recipe.type || typesOf(primary)[0] || meta("og:type"),
      language: document.documentElement.lang || "",
      selection,
      favicon,
      images,
      ldTypes: unique(ld.flatMap(typesOf)),
    };
  }

  /* ------------------------------------------------------------------ CSS paths */

  const unstableClass = (name) => /\d{3,}|^(css|sc|jsx|svelte|emotion|tw)-|^_|[A-Z].*[A-Z].*\d|--|^(is|has)-(active|hover|selected|open|focus)/.test(name);

  /** A selector for an element that survives on the site's other pages where it can. */
  function cssPath(el) {
    if (!(el instanceof Element)) return "";
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement && parts.length < 6) {
      if (node.id && /^[A-Za-z][\w-]{1,40}$/.test(node.id) && !/\d{3,}/.test(node.id)) {
        parts.unshift(`#${CSS.escape(node.id)}`);
        break;
      }
      let part = node.tagName.toLowerCase();
      const classes = [...node.classList].filter((c) => !unstableClass(c)).slice(0, 2);
      if (classes.length) part += classes.map((c) => `.${CSS.escape(c)}`).join("");
      const parent = node.parentElement;
      if (parent) {
        const same = [...parent.children].filter((child) => child.tagName === node.tagName && (!classes.length || classes.every((c) => child.classList.contains(c))));
        if (same.length > 1) part += `:nth-of-type(${[...parent.children].filter((c) => c.tagName === node.tagName).indexOf(node) + 1})`;
      }
      parts.unshift(part);
      node = parent;
      const selector = parts.join(" > ");
      try {
        if (document.querySelectorAll(selector).length === 1) return selector;
      } catch {
        /* keep climbing */
      }
    }
    return parts.join(" > ");
  }

  /* ------------------------------------------------------------------ what an element holds */

  function imageOf(el) {
    if (!el) return "";
    if (el.tagName === "IMG") return largestFromSrcset(el.srcset) || el.currentSrc || el.src || absolute(el.getAttribute("data-src"));
    if (el.tagName === "VIDEO" && el.poster) return el.poster;
    if (el.tagName === "SOURCE") return largestFromSrcset(el.srcset);
    const inner = el.querySelector?.("img");
    if (inner && inner.getBoundingClientRect().width >= el.getBoundingClientRect().width * 0.6) return imageOf(inner);
    const bg = getComputedStyle(el).backgroundImage;
    const m = bg && bg !== "none" ? bg.match(/url\(["']?(.+?)["']?\)/) : null;
    return m ? absolute(m[1]) : "";
  }

  /** The short texts of a list-like element: its links, list items or chips. */
  function listOf(el) {
    const leaves = [...el.querySelectorAll("a, li, button, [class*=tag], [class*=chip], [class*=badge]")]
      .filter((child) => !child.querySelector("a, li"))
      .map((child) => clean(child.textContent).replace(/^#/, ""))
      .filter((value) => value && value.length <= 50);
    if (leaves.length >= 2) return unique(leaves).slice(0, 40);
    return unique(clean(el.innerText).split(/\s*[,;|\n·•/]\s*/).filter((v) => v && v.length <= 50)).slice(0, 40);
  }

  function readElement(el) {
    const link = el.closest("a[href]");
    const time = el.closest("time[datetime]") || el.querySelector?.("time[datetime]");
    const value = clean(el.innerText || el.textContent || el.getAttribute?.("content") || el.getAttribute?.("alt") || "");
    return {
      text: value.slice(0, 8000),
      list: listOf(el),
      href: link ? link.href : "",
      image: imageOf(el),
      date: parseDate(time?.getAttribute("datetime") || value),
      number: parsePrice(value)?.amount ?? null,
      selector: cssPath(el),
    };
  }

  /* ------------------------------------------------------------------ overlays */

  const Z = 2147483646;
  let session = null;

  function makeLayer() {
    const host = document.createElement("hallery-clipper");
    host.style.cssText = `all: initial; position: fixed; inset: 0; z-index: ${Z}; pointer-events: none;`;
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `
      <style>
        :host { all: initial; }
        .box { position: fixed; pointer-events: none; border: 2px solid #4b8b60; background: rgb(75 139 96 / 0.14); border-radius: 6px; transition: all 60ms ease-out; display: none; box-shadow: 0 0 0 1px #fff; }
        .tip { position: fixed; pointer-events: none; font: 12px/1.35 "Be Vietnam Pro", "Segoe UI", system-ui, sans-serif; color: #fff; background: #1a1917; padding: 4px 8px; border-radius: 6px; max-width: 320px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: none; }
        .bar { position: fixed; top: 12px; left: 50%; transform: translateX(-50%); pointer-events: auto; font: 13px/1.4 "Be Vietnam Pro", "Segoe UI", system-ui, sans-serif; color: #fff; background: #1a1917; padding: 8px 8px 8px 14px; border-radius: 999px; display: flex; gap: 10px; align-items: center; box-shadow: 0 8px 30px rgb(0 0 0 / 0.3); }
        .bar b { color: #9fd3ae; font-weight: 600; }
        .bar kbd { font: 11px ui-monospace, monospace; background: #333; border-radius: 4px; padding: 1px 5px; }
        .bar button { all: unset; cursor: pointer; background: #4b8b60; color: #fff; border-radius: 999px; padding: 4px 12px; font-weight: 600; }
        .bar button.ghost { background: #333; }
        .mark { position: fixed; pointer-events: none; border: 3px solid #4b8b60; border-radius: 8px; }
        .mark::after { content: "✓"; position: absolute; top: 4px; right: 4px; width: 20px; height: 20px; border-radius: 50%; background: #4b8b60; color: #fff; font: 700 13px/20px system-ui; text-align: center; }
        .dim { position: fixed; inset: 0; background: rgb(0 0 0 / 0.35); pointer-events: auto; cursor: crosshair; }
        .rect { position: fixed; border: 2px solid #fff; box-shadow: 0 0 0 9999px rgb(0 0 0 / 0.35); background: transparent; display: none; }
        .size { position: fixed; font: 11px ui-monospace, monospace; color: #fff; background: #1a1917; padding: 2px 6px; border-radius: 4px; display: none; }
      </style>
      <div class="box"></div><div class="tip"></div>`;
    document.documentElement.appendChild(host);
    return { host, root, box: root.querySelector(".box"), tip: root.querySelector(".tip") };
  }

  function bar(layer, html, buttons = []) {
    const el = document.createElement("div");
    el.className = "bar";
    el.innerHTML = `<span>${html}</span>`;
    for (const { label, ghost, onClick } of buttons) {
      const button = document.createElement("button");
      button.textContent = label;
      if (ghost) button.className = "ghost";
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        onClick();
      });
      el.appendChild(button);
    }
    layer.root.appendChild(el);
    return el;
  }

  const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

  function endSession() {
    if (!session) return;
    session.cleanup();
    session = null;
  }

  /** Blocks the page from reacting to clicks meant for the picker. */
  function swallow(handler) {
    const types = ["click", "mousedown", "mouseup", "pointerdown", "pointerup", "auxclick", "dblclick", "contextmenu"];
    const block = (event) => {
      if (event.composedPath().some((node) => node instanceof Element && node.classList?.contains("bar"))) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.type === "click") handler(event);
    };
    for (const type of types) window.addEventListener(type, block, true);
    return () => types.forEach((type) => window.removeEventListener(type, block, true));
  }

  function placeBox(layer, el, label) {
    const rect = el.getBoundingClientRect();
    Object.assign(layer.box.style, { display: "block", left: `${rect.left - 2}px`, top: `${rect.top - 2}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    layer.tip.textContent = label;
    const tipTop = rect.top > 30 ? rect.top - 26 : rect.bottom + 6;
    Object.assign(layer.tip.style, { display: "block", left: `${Math.max(4, rect.left)}px`, top: `${tipTop}px` });
  }

  /** The topmost picture under the pointer, looking through overlays sites put above images. */
  function imageAt(x, y) {
    for (const el of document.elementsFromPoint(x, y)) {
      if (el.closest("hallery-clipper")) continue;
      const src = imageOf(el);
      if (src) return { el, src };
    }
    return null;
  }

  /* pick one part of the page for a field */
  function startPick({ label, wants }) {
    endSession();
    const layer = makeLayer();
    let current = null;
    let stack = [];
    const describe = (el) => {
      const info = readElement(el);
      if (wants === "image") return info.image ? `Ảnh: ${info.image.split("/").pop().slice(0, 50)}` : "Không có ảnh ở đây";
      if (wants === "list") return `${info.list.length} mục: ${info.list.slice(0, 4).join(", ")}`;
      if (wants === "url") return info.href || info.image || info.text;
      if (wants === "date") return info.date || `“${info.text.slice(0, 40)}” — không đọc ra ngày`;
      if (wants === "number") return info.number != null ? String(info.number) : `“${info.text.slice(0, 40)}” — không có số`;
      return info.text.slice(0, 80) || "(trống)";
    };
    const show = (el) => {
      current = el;
      placeBox(layer, el, describe(el));
    };
    const onMove = (event) => {
      const target =
        wants === "image" ? imageAt(event.clientX, event.clientY)?.el : document.elementFromPoint(event.clientX, event.clientY);
      if (!target || target.closest("hallery-clipper") || target === current) return;
      stack = [];
      show(target);
    };
    const onKey = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        chrome.runtime.sendMessage({ type: "pick-cancel" });
        endSession();
      } else if (event.key === "ArrowUp" && current?.parentElement && current.parentElement !== document.body) {
        event.preventDefault();
        stack.push(current);
        show(current.parentElement);
      } else if (event.key === "ArrowDown" && stack.length) {
        event.preventDefault();
        show(stack.pop());
      } else if (event.key === "Enter" && current) {
        event.preventDefault();
        finish();
      }
    };
    const finish = () => {
      if (!current) return;
      const info = readElement(current);
      chrome.runtime.sendMessage({ type: "pick-result", info });
      endSession();
    };
    const unswallow = swallow(() => finish());
    bar(layer, `Chọn phần cho <b>${escapeHtml(label)}</b> &nbsp;<kbd>↑</kbd> khung lớn hơn &nbsp;<kbd>Esc</kbd> huỷ`, [
      { label: "Huỷ", ghost: true, onClick: () => { chrome.runtime.sendMessage({ type: "pick-cancel" }); endSession(); } },
    ]);
    document.addEventListener("mousemove", onMove, true);
    document.addEventListener("keydown", onKey, true);
    session = {
      cleanup() {
        unswallow();
        document.removeEventListener("mousemove", onMove, true);
        document.removeEventListener("keydown", onKey, true);
        layer.host.remove();
      },
    };
  }

  /* click pictures one after another */
  function startImages({ label }) {
    endSession();
    const layer = makeLayer();
    const marks = new Map();
    let hover = null;
    const reposition = () => {
      for (const [el, mark] of marks) {
        const r = el.getBoundingClientRect();
        Object.assign(mark.style, { left: `${r.left - 3}px`, top: `${r.top - 3}px`, width: `${r.width}px`, height: `${r.height}px` });
      }
      if (hover) placeBox(layer, hover.el, "Bấm để thêm");
    };
    const onMove = (event) => {
      const found = imageAt(event.clientX, event.clientY);
      if (!found) {
        hover = null;
        layer.box.style.display = layer.tip.style.display = "none";
        return;
      }
      hover = found;
      placeBox(layer, found.el, marks.has(found.el) ? "Đã thêm — bấm để bỏ" : "Bấm để thêm");
    };
    const toggle = () => {
      if (!hover) return;
      const { el, src } = hover;
      if (marks.has(el)) {
        marks.get(el).remove();
        marks.delete(el);
        chrome.runtime.sendMessage({ type: "image-unpicked", src });
      } else {
        const mark = document.createElement("div");
        mark.className = "mark";
        layer.root.appendChild(mark);
        marks.set(el, mark);
        const r = el.getBoundingClientRect();
        chrome.runtime.sendMessage({
          type: "image-picked",
          image: { src, w: el.naturalWidth || Math.round(r.width), h: el.naturalHeight || Math.round(r.height), from: "đã chọn", selector: cssPath(el) },
        });
      }
      reposition();
    };
    const done = () => {
      chrome.runtime.sendMessage({ type: "images-done" });
      endSession();
    };
    const onKey = (event) => {
      if (event.key === "Escape" || event.key === "Enter") {
        event.preventDefault();
        done();
      }
    };
    const unswallow = swallow(toggle);
    bar(layer, `Bấm các ảnh để thêm vào <b>${escapeHtml(label)}</b>`, [{ label: "Xong", onClick: done }]);
    document.addEventListener("mousemove", onMove, true);
    document.addEventListener("keydown", onKey, true);
    addEventListener("scroll", reposition, true);
    session = {
      cleanup() {
        unswallow();
        document.removeEventListener("mousemove", onMove, true);
        document.removeEventListener("keydown", onKey, true);
        removeEventListener("scroll", reposition, true);
        layer.host.remove();
      },
    };
  }

  /* drag a rectangle to screenshot */
  function startRegion({ label }) {
    endSession();
    const layer = makeLayer();
    const dim = document.createElement("div");
    dim.className = "dim";
    const rectEl = document.createElement("div");
    rectEl.className = "rect";
    const size = document.createElement("div");
    size.className = "size";
    layer.root.append(dim, rectEl, size);
    bar(layer, `Kéo để chụp một vùng cho <b>${escapeHtml(label)}</b> &nbsp;<kbd>Esc</kbd> huỷ`, [
      { label: "Huỷ", ghost: true, onClick: () => { chrome.runtime.sendMessage({ type: "region-cancel" }); endSession(); } },
    ]);
    let start = null;
    let rect = null;
    const draw = (x, y) => {
      rect = { x: Math.min(start.x, x), y: Math.min(start.y, y), w: Math.abs(x - start.x), h: Math.abs(y - start.y) };
      Object.assign(rectEl.style, { display: "block", left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.w}px`, height: `${rect.h}px` });
      dim.style.background = "transparent";
      size.textContent = `${Math.round(rect.w)} × ${Math.round(rect.h)}`;
      Object.assign(size.style, { display: "block", left: `${rect.x}px`, top: `${Math.max(0, rect.y - 22)}px` });
    };
    dim.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      start = { x: event.clientX, y: event.clientY };
      dim.setPointerCapture(event.pointerId);
    });
    dim.addEventListener("pointermove", (event) => start && draw(event.clientX, event.clientY));
    dim.addEventListener("pointerup", () => {
      if (!rect || rect.w < 8 || rect.h < 8) {
        start = null;
        rectEl.style.display = size.style.display = "none";
        dim.style.background = "";
        return;
      }
      const result = { ...rect, dpr: devicePixelRatio, vw: innerWidth, vh: innerHeight };
      endSession();
      // Two frames, so the overlay is gone from the screen before the panel takes the shot.
      requestAnimationFrame(() => requestAnimationFrame(() => chrome.runtime.sendMessage({ type: "region-result", rect: result })));
    });
    const onKey = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        chrome.runtime.sendMessage({ type: "region-cancel" });
        endSession();
      }
    };
    document.addEventListener("keydown", onKey, true);
    session = {
      cleanup() {
        document.removeEventListener("keydown", onKey, true);
        layer.host.remove();
      },
    };
  }

  /* ------------------------------------------------------------------ remembered parts */

  /** Re-reads the parts the reader picked on this site before. */
  function applyRules(rules) {
    const out = {};
    for (const [key, rule] of Object.entries(rules ?? {})) {
      try {
        if (rule.images) {
          const srcs = rule.images
            .map((selector) => document.querySelector(selector))
            .filter(Boolean)
            .map((el) => ({ src: imageOf(el), w: el.naturalWidth || 0, h: el.naturalHeight || 0, from: "đã nhớ", selector: cssPath(el) }))
            .filter((image) => image.src);
          if (srcs.length) out[key] = { images: srcs };
          continue;
        }
        const el = document.querySelector(rule.selector);
        if (el) out[key] = readElement(el);
      } catch {
        /* a selector the page no longer matches */
      }
    }
    return out;
  }

  async function readBlob(url) {
    const response = await fetch(url);
    const blob = await response.blob();
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  /* ------------------------------------------------------------------ messages */

  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    switch (message?.type) {
      case "ping":
        reply({ ok: true });
        return false;
      case "extract":
        try {
          reply({ ok: true, data: extract() });
        } catch (error) {
          reply({ ok: false, error: String(error) });
        }
        return false;
      case "pick-start":
        startPick(message);
        reply({ ok: true });
        return false;
      case "images-start":
        startImages(message);
        reply({ ok: true });
        return false;
      case "region-start":
        startRegion(message);
        reply({ ok: true });
        return false;
      case "session-end":
        endSession();
        reply({ ok: true });
        return false;
      case "apply-rules":
        reply({ ok: true, values: applyRules(message.rules) });
        return false;
      case "read-blob":
        readBlob(message.url).then(
          (dataUrl) => reply({ ok: true, dataUrl }),
          (error) => reply({ ok: false, error: String(error) }),
        );
        return true;
      default:
        return false;
    }
  });
})();
