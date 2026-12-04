# Hallery — context handoff

Paste this to an agent picking up work on this repo. Written 19/08/2026, at commit `cdd6b62`.

---

## 1. Sản phẩm là gì

Hallery là **giao diện thay thế cho Notion**, lấy **Gallery view làm trung tâm** (không phải một Notion client đa năng).
Điểm khác biệt duy nhất so với việc mở Notion trực tiếp: người dùng **tự quyết định mỗi property hiển thị ra sao**
và **card được sắp xếp thế nào**, thay vì chịu cách render mặc định của Notion.

Cấu trúc điều hướng: **Card → Card Detail → Edit**.

Ngôn ngữ UI: **tiếng Việt**. Anh/Việt là việc của Phase 8.

---

## 2. Ranh giới kiến trúc — QUAN TRỌNG NHẤT

> **Hallery chỉ đọc dữ liệu Notion và ghi giá trị. Không bao giờ tạo, sửa, hay xoá property / cấu trúc database trong Notion.**

Quy tắc chủ đạo do chủ dự án đặt ra và đã nhấn mạnh nhiều lần. Hệ quả:

| Khái niệm | Nghĩa trong Hallery |
|---|---|
| "Xoá" một item | Ngừng quản lý trong Hallery. Trang Notion gốc **còn nguyên**. |
| Category / Streak / Native button | **Không phải** property mới trong Notion. Là lớp diễn giải đặt trên dữ liệu có sẵn. |
| Đổi tên property | Chỉ đổi tên hiển thị trong Hallery (`displayConfig.nameOverride`). Notion không biết. |
| "Không quản lý" một prop | Cờ `PropertyConfig.disabled`. Prop trong Notion nguyên vẹn, Hallery coi như không tồn tại. |
| Sắp xếp nav bar | Chỉ trong Hallery. |
| Cover, layout, display config | Metadata riêng của Hallery, lưu trong Postgres (Supabase). |

Vì Notion không có chỗ lưu "prop này nên hiển thị thế nào", Hallery vận hành một **shadow schema** song song,
ánh xạ theo `database_id` + `property_id`. Đây là toàn bộ giá trị khác biệt của sản phẩm.

**Hai ngoại lệ đã được chấp thuận, đều là ghi *giá trị* chứ không sửa schema:**
- Thêm option mới cho Select/Multi-select (tác dụng phụ của việc ghi giá trị cho một page).
- **Tạo page mới** qua form (`pages.create` với `parent.data_source_id`) và **upload ảnh** vào page cover /
  prop Files / nội dung page — xem Phase 6.

---

## 3. Stack và những cái bẫy đã gặp

```
Next.js 16.3.1 (App Router, Turbopack)  ·  React 19.2  ·  TypeScript  ·  Tailwind v4
Prisma 7.9.1 + Postgres (Supabase) qua @prisma/adapter-pg  ·  Supabase Storage (ảnh bìa)
Vercel (vùng sin1, cùng Singapore với Supabase)
@notionhq/client v5.25.2  ·  @dnd-kit/core  ·  sharp
```

**Bẫy đã mất thời gian, đừng vấp lại:**

1. **Đây KHÔNG phải Next.js bạn quen.** `AGENTS.md` yêu cầu đọc `node_modules/next/dist/docs/` trước khi viết code.
   Typed routes (`PageProps<"/galleries/[galleryId]">`, `RouteContext<...>`), `params`/`searchParams` là Promise.

2. **Notion SDK v5 dùng model `data_sources`, không phải `database` trực tiếp.**
   Query bằng `notion.dataSources.query({ data_source_id })`. Model `Gallery` lưu cả hai id, unique theo `notionDataSourceId`.

3. **Prisma 7 bắt buộc driver adapter.** Dùng `@prisma/adapter-pg` (`lib/db.ts`). Hai chuỗi kết nối:
   `DATABASE_URL` = transaction pooler cổng 6543 (app), `DIRECT_URL` = session pooler cổng 5432 (chỉ `prisma migrate`).
   Biến môi trường đủ bộ ở `.env.example`. `src/generated` bị gitignore → script `build` chạy `prisma generate` trước.
   (Trước 06/10/2026 là SQLite `dev.db` + libsql; 21 migration SQLite đã gộp thành một baseline Postgres, bản cũ ở lịch sử git.)
   ⚠ **Mỗi migration tạo bảng mới phải `ENABLE ROW LEVEL SECURITY` cho bảng đó** — Supabase mở schema `public` qua
   Data API, không RLS thì ai có anon key cũng đọc được token Notion.

4. **Dev server ôm Prisma client cũ sau mỗi lần migrate.** Triệu chứng: `no such column: …` hoặc
   `Cannot read properties of undefined (reading 'findMany')`. → **Restart dev server sau mỗi `prisma migrate`.**

5. **Turbopack giữ chunk cũ khi thêm component mới.** Triệu chứng lạ hơn nhiều: `tsc` và `npm run build` **sạch**,
   nhưng trên trình duyệt nút bấm không phản hồi, hoặc console báo `X is not defined` với một component vừa viết.
   Gặp **3 lần trong một phiên**. → `rm -rf .next` rồi restart. Đừng đi tìm bug trong code trước khi thử cái này.

6. **`prisma migrate dev` không chạy được ở môi trường non-interactive** khi migration có thao tác mất dữ liệu.
   Đường vòng: `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script -o <file>`
   rồi `prisma migrate deploy`.

7. **URL file Notion là signed URL, hết hạn ~1 giờ.** Không được cache URL. Đã xử lý bằng cách tải bytes về.

8. **`file.notion.com` chặn hotlink** — ảnh chỉ load trong chính Notion. URL `prod-files-secure.s3...` thì bình thường.

9. **Notion từ chối import chính signed URL của nó.** `fileUploads.create({ mode: "external_url" })` trả
   `validation_error`. Muốn upload phải tự tải bytes rồi `single_part`.

10. **Rate limit Notion ~3 req/s.** Thao tác N+1 theo số item phải cache hoặc tải lười. DB test có **90 item**
    (nay 94, xem mục 5).

11. **Schema Notion KHÔNG cho biết formula trả ra kiểu gì** — chỉ có `expression`. Kiểu chỉ lộ ra ở giá trị page.

12. **Property id của Notion có thể đã percent-encode sẵn** — ví dụ `M%5BL%7B`. Đừng `encodeURIComponent` thêm
    lần nữa khi bỏ lên URL: `URLSearchParams` đã lo rồi, decode hai lần thì id không khớp gì cả và **filter
    im lặng trả về rỗng**. Đây là một bug thật đã xảy ra.

13. **`aspect-ratio` thua chiều cao xác định.** Ô ảnh là con của flex sẽ bị `align-items: stretch` kéo cao bằng
    hàng, và khi đó tỉ lệ không còn giữ. → `self-start` cho mọi khung ảnh nằm trong flex row.

14. **Đừng dùng script Python ghi đè file nguồn.** Một lần crash giữa chừng đã làm rỗng `page.tsx`
    (phải khôi phục từ git). Dùng công cụ Edit/Write.

---

## 4. Hiện trạng

Route hiện có — **chỉ còn bấy nhiêu**, `settings/cover` và `settings/layout` đã bị xoá:

```
/                                  Dashboard workspace → gallery
/connect                           Dán internal integration token
/workspaces/[id]/pick              Liệt kê data source đã share, thêm làm Gallery
/galleries/[id]                    Gallery grid + toolbar + form thêm item
/galleries/[id]/items/[pageId]     Card Detail + Edit
/galleries/[id]/settings/card      Bố cục 3 view mode (xem 4.5)
/galleries/[id]/settings/category  Trục phân loại
/galleries/[id]/settings/display   Danh sách prop + cấu hình hiển thị
/galleries/[id]/settings/table     Cột của view dạng Bảng (xem 4.7d)
```

### 4.1 Phase 0 — Nền móng ✅

Kết nối bằng **paste token thủ công**, chưa phải OAuth.

### 4.2 Phase 1 — Display & Edit ✅

**Display config** (JSON trong `PropertyConfig.displayConfig`, và bản riêng cho Card Detail trong
`PropertyConfig.detailDisplayConfig`):
- Number: `plain` / `rate` (max sao) / `duration` (nhập giờ+phút → lưu tổng phút) / `with_text`
- URL: `link` / `button` (nhãn riêng)
- Date: `full` / `month_only` / `year_only`
- Select / Status / Multi-select: `pill` / `text`, kèm prefix/suffix
- Text: prefix/suffix
- `nameOverride`: đổi tên hiển thị, không đụng Notion

**Edit ghi ngược Notion** qua `pages.update`: title, rich_text, number, url, email, phone, checkbox, date,
select, status, multi_select. Field read-only (formula, rollup, created_time…) tự khoá kèm ghi chú.

**Ảnh bìa:** nguồn ảnh chọn trong editor bố cục (`coverSource`): ảnh bìa page / prop Files hoặc URL /
**ảnh đầu tiên trong nội dung page**. **Ctrl + kéo** để chỉnh vị trí, lưu riêng từng page (`CoverPosition`).
Ảnh tải lười theo IntersectionObserver qua `/api/galleries/[id]/cover-preview`, có thumbnail WebP và bản đầy đủ
lưu vào bucket riêng tư `covers` trên Supabase Storage (`lib/blob-store.ts`, tự tạo bucket khi ghi lần đầu, ngân sách
700 MB, bỏ file ghi cũ nhất trước) nên không phụ thuộc signed URL. Ảnh tới trình duyệt chỉ qua `/api/covers`, sau
đăng nhập (cache `private`). Thiếu `SUPABASE_URL`/`SUPABASE_SECRET_KEY` thì không lưu gì, dùng URL Notion như khi tải hỏng.

**Chưa làm:** hiển thị/sửa **Relation**, sửa **People** và **Files**, prop Files nhiều ảnh.

### 4.3 Phase 2 — Layout Builder ❌ đã bị thay thế

Builder riêng cho Card Detail (`settings/layout`, `DetailLayout`, `LayoutTemplate`) **đã xoá hoàn toàn**.
Card Detail nay dùng chung định dạng `CardLayout` với gallery card — xem 4.5.

### 4.4 Phase 3 — Formula & Category ✅ (trừ trục Relation)

**Formula/Rollup** được đối xử theo kiểu chúng trả về. Kiểu dò từ một page mẫu ngay trong Gallery
(0 request thêm), lưu vào `PropertyConfig.resolvedType`.

**Category** — `…/settings/category`. Trạng thái nằm trên URL nên share/back được.
- Trục **select / multi_select / status**: 0 API call
- Trục **relation**: vẫn **vô hiệu hoá**, lọc bỏ ở `galleries/[galleryId]/page.tsx`. **Chưa làm** — bị chặn,
  xem mục 5.
- Số đếm nay **chính xác** vì snapshot đã phân trang hết (không còn `7+`).

### 4.5 Bố cục card — một màn, ba view mode ✅

`…/settings/card` có tab **Gallery card · Card Detail · Form thêm**. Cả ba dùng chung định dạng `CardLayout`
và chung editor; giữ cả ba trong state cùng lúc, một nút Lưu commit tất cả.

**Khác nhau giữa ba mode:**

| | Gallery card | Card Detail | Form thêm |
|---|---|---|---|
| Chiều ảnh + vị trí ảnh | ✅ | ✅ riêng | ✅ riêng |
| Độ rộng | `cardsPerRow` | `detailWidth` px (mặc định 880) | popup ~420px |
| Cấu hình prop | display config | `detailDisplayConfig` riêng | bắt buộc + giá trị mặc định |
| Ô "ảnh" | **Lấy ảnh từ** (`coverSource`) | dùng chung nguồn | **Lưu ảnh vào** (`formCoverTarget`) |
| Tray prop | mọi prop đang quản lý | như gallery | **chỉ 11 kiểu ghi được** |

**Chiều ảnh:** Ngang · Dọc · **Đối xứng**. Đối xứng là khung 1:1, bên trong chọn **Vuông** hay **Tròn**
(`coverAspect: "square" | "circle"`). Tròn không phải hướng thứ tư — nó cùng khung, cùng bố cục, chỉ khác lúc vẽ.

**Layer 1** (6 bố cục, ảnh ngang chỉ có 3): Ảnh trên · Ảnh trái · Ảnh trái + ô dưới · Ảnh phải · Chỉ ảnh · Không ảnh.
**Layer 2**: mỗi khung tối đa **2 cột × 3 dòng**, ô layer 2 không chia tiếp.

**Loại card & độ rộng cố định:** Ngang 100% · Extra ngang 120% · Dọc 75%.
"Số card mỗi hàng" định nghĩa *một card ngang thường rộng bao nhiêu*.

**Gộp ô** và **Overlay** (tối đa 3 prop đè lên ảnh) như cũ.

Card Detail chưa custom thì **mượn nguyên bố cục gallery card**, kể cả cover. Có nút **Sync từ gallery card**.

### 4.6 Phase 5 — Vận hành Gallery ✅ (trừ trục Relation)

**Snapshot có phân trang** (`lib/gallery-notion-cache.ts`): đi hết cursor, cache 60s trong `GalleryNotionCache`,
`PAGE_SIZE = 50`, `MAX_PAGES = 50` → **trần 2.500 dòng**, giãn 340ms/request cho khớp rate limit.
Vượt trần thì `has_more` ở lại true và mọi bộ đếm hiểu là "còn nữa".

**Toolbar trên gallery** (`lib/gallery-query.ts` + `components/gallery-toolbar.tsx`) — tất cả chạy **cục bộ**
trên snapshot, không đẩy sang Notion, nên đổi filter không tốn request:
- **Search** quét mọi prop đang quản lý, không chỉ tiêu đề
- **Filter** nhiều điều kiện, toán tử theo kiểu prop
- **Sort** nhiều mức, **kéo tay cầm `⠿` để đổi thứ tự mức**; giá trị trống luôn chìm xuống đáy
- **Group** theo prop, multi-select xuất hiện ở mọi nhóm nó thuộc về
- **Random pick** bốc trong tập đang lọc, tắt được ở Cài đặt hiển thị

Filter/sort đi trên URL dưới dạng **JSON** (không phải chuỗi phân tách — xem bẫy 12).
Mở một item mang theo view qua param `back`, nên bấm quay lại không mất filter.

**Cài đặt hiển thị** đổi thành danh sách prop bên trái + editor bên phải. Mỗi prop có nút
**"Không quản lý nữa"** → `PropertyConfig.disabled`: rời khỏi card, Card Detail, sort, filter **và search**.
Prop bị tắt dồn xuống khung riêng cuối danh sách, vẫn tìm được, bật lại được.

### 4.7 Phase 6 — Create Form ✅

Nút **"+ Thêm item"** cạnh toolbar mở popup, dựng theo `formCard`. `pages.create` với
`parent.data_source_id` — thêm **dòng mới**, không đụng schema.

- **Mặc định mỗi field**: giá trị cố định · **hôm nay** (prop date) · **giữ như lần nhập trước**
  (lưu ở `formLastValues`, cập nhật sau mỗi lần thêm)
- **Bắt buộc**: khái niệm của riêng Hallery (Notion không có), chặn cả ở client lẫn server
- **Ảnh**: kéo thả · dán (Ctrl+V) · bấm chọn file. Trần 20MB (giới hạn single-part của Notion), chặn file
  không phải ảnh. Upload 2 call (`fileUploads.create` + `send`) **trước khi** tạo page, rồi gắn id vào luôn
  lệnh tạo nên không tốn lượt ghi thứ hai.
- **Lưu ảnh vào** (`formCoverTarget`): ảnh bìa page · **nội dung page** (image block) · prop Files.
  Đích "nội dung page" khép vòng với nguồn `content_image` của gallery.

### 4.7b Đại tu 06/10/2026 (`0a24813`, `c5289f4`)

- **Snapshot**: phục vụ bản lưu tới **24 giờ** rồi đồng bộ nền; heartbeat tự `router.refresh()` khi có thay đổi.
  Notion lỗi mà đã có bản lưu → hiện bản lưu + banner; chưa có → màn hướng dẫn sửa (`components/notion-problem`).
  Lỗi được phân loại ở `lib/notion-errors.ts` (token hỏng / chưa share / rate limit / mất mạng).
- **Lưu item chỉ gửi field đã đổi**, ghi theo **property id** (không theo tên). Sửa được tiêu đề; date giữ giờ +
  ngày kết thúc; bỏ tick checkbox được (form có `__fields` manifest).
- **Render prop** (`components/property-value.tsx`): URL thiếu `https://` được bù; link button hiện tên miền; email/
  phone là `mailto:`/`tel:`; rich text giữ link + định dạng; Files mở qua `/api/galleries/[id]/files` (ký lại URL
  hết hạn); Relation hiện tên item và mở item trong Hallery nếu bảng đích là gallery (đã kiểm với relation tự trỏ
  "Chapters Data"), không thì link sang Notion.
- **Native button** (Phase 4, phần button): gán hành động cho prop Button của Notion ở Cài đặt hiển thị — chỉ ghi
  giá trị (set/clear, hôm nay/bây giờ, cộng số, tick, thêm/bỏ option). Lưu ở `displayConfig.button`.
  ⚠ Đường ghi của nút **chưa chạy thử trên Notion thật** (chỉ "Hentai Gallery" có prop Button, là dữ liệu thật).
- **Kết nối**: trang `/connect` hướng dẫn từng bước + link tạo integration; dán lại cùng integration không tạo
  workspace trùng (khớp bot id / token); `/connect?workspace=<id>` kết nối lại; trang chọn database phân trang +
  tìm kiếm; trang chủ có Kết nối lại / Gỡ workspace (chỉ phía Hallery).
- **UI**: design tokens trong `globals.css` (`bg-brand`, `text-ink`, `border-line`, `.btn`, `.input`, `.panel`…),
  font Inter (có subset tiếng Việt), bỏ dark mode hỏng, grid card co cột theo container query, sidebar dính +
  drawer trên điện thoại, settings dùng chung `SettingsHeader` và giữ `?view=`.

### 4.7c Giao diện mới + rà soát flow 06/10/2026 (`e5bd425`, `0bf1c23`)

- **Giao diện**: canvas giấy pha màu nhấn, nội dung nằm trên một "sheet" bo tròn; nút pill, tab dạng segmented,
  card giữ ảnh bìa như ảnh trong khung (`.g-mat`/`.g-pic`). Font **Be Vietnam Pro** (chữ) + **Bricolage Grotesque**
  (tiêu đề, class `.display`). Icon SVG chung ở `components/icons.tsx` (+ logo `LogoMark`).
- **Sáng/tối/theo máy + 5 màu nhấn** (Phase 8, phần giao diện): mọi token là cặp `light-dark()` trong `globals.css`;
  lựa chọn lưu ở cookie `hallery-theme`/`hallery-accent`, layout đọc cookie nên không nháy. Chỉnh ở chân sidebar.
  Màu palette Tailwind (chip màu Notion, editor) được đảo trong `:root` để tự tối theo.
- **Tính năng thêm**: Ctrl+K tìm gallery + item toàn bộ (`lib/global-search.ts`, `/api/search`, chỉ đọc snapshot);
  ‹ › / phím mũi tên chuyển item trong popup (đọc thứ tự từ grid phía sau, không tốn payload); pill trạng thái
  đồng bộ = nút "đồng bộ ngay"; đổi tên gallery (bấm đúp tiêu đề / menu); dời view trái/phải; xoá hẳn khỏi thùng
  rác / dọn sạch; dashboard có ảnh ghép bìa + số item + lần đồng bộ.
- **Flow đã sửa**: "+ Thêm gallery" vào thẳng trang chọn database; settings giữ cả trạng thái gallery qua `?back=`;
  **bỏ nút "Xoá hết"** (nó xoá luôn bộ lọc đã lưu của view khi chỉ đang tìm kiếm); form không mất chữ khi server
  báo lỗi (submit thủ công, tránh React reset form); đóng popup / chuyển item khi đang sửa dở thì hỏi
  (`lib/unsaved-guard.ts`); editor bố cục cảnh báo khi rời trang chưa lưu và báo "Đã lưu"; sau khi thêm item có
  link "Mở item"; detail dùng nguồn ảnh bìa của view đang mở; gallery trong thùng rác có màn khôi phục; kết nối lại
  token quay về đúng trang đang lỗi (`?return=`).
- **Exception**: action tạo/lưu/nút coi mọi bước sau khi Notion đã ghi là phụ (không báo lỗi giả → không tạo
  trùng); upload ảnh tới 21 MB (`next.config.ts`); `error.tsx` riêng cho gallery và popup item + `global-error.tsx`;
  property mới đăng ký bằng upsert; cover lookup lỗi trả 503 để card hiện "Thử lại".
- **Đã bỏ**: ô lọc gallery trong sidebar (Ctrl+K thay), gợi ý "Giữ Ctrl rồi kéo" hiện trên mọi ảnh khi hover
  (giờ chỉ hiện khi đang giữ Ctrl).

### 4.7d View dạng Bảng 06/10/2026

Mỗi view chọn **Gallery** hoặc **Bảng** ở đầu menu **Tuỳ chỉnh** (`layoutConfig.viewType`, mặc định gallery).
Đổi dạng thì danh sách cài đặt bên dưới đổi ngay (trước cả khi server trả lời), và tab trong `SettingsHeader` đổi theo:

| | Gallery | Bảng |
|---|---|---|
| Hiển thị | định dạng prop + số card mỗi hàng | định dạng prop, **ẩn số card mỗi hàng** (lưu form không reset nó) |
| Tab thứ 2 | Bố cục card | **Cột bảng** (`settings/table`) |
| Card editor | 3 tab | tab **Card Detail & form** — bỏ tab Gallery card |
| Phân loại | như cũ | như cũ |

- **Cột bảng** (`layoutConfig.table`, `lib/table-layout.ts`, editor `settings/table/table-columns-editor.tsx`) — dựng
  trên **bảng xem trước** bằng 5 item thật (dòng xem trước `inert`, nút native không chạy được):
  - **Kéo-thả** (dnd-kit): kéo chip từ khay "Chưa có trong bảng" lên tiêu đề để thêm cột, kéo tiêu đề để đổi thứ tự, thả về
    khay để ẩn. Mỗi thao tác có nút thay thế (bấm chip = thêm cuối; ‹ › và "Ẩn cột" trong panel). Đã kiểm kéo bằng bàn phím.
  - **Từng cột**: tên cột riêng cho bảng, độ rộng 80–640px, căn trái/giữa/phải, nội dung dài theo bảng/ngắt dòng/một dòng,
    **cách hiển thị riêng cho bảng** (`column.display`; trống = dùng `displayConfig` ở Hiển thị). Tiêu đề không ẩn được
    nhưng đặt ở đâu cũng được.
  - **Ảnh**: vị trí không hiện / trong ô tiêu đề / **cột riêng** (pseudo-cột `__cover__`, kéo được như prop), hình
    vuông/tròn/ngang 16:9/dọc 3:4, cỡ 24/36/56px, nguồn ảnh (= `coverSource` chung của view).
  - **Cả bảng**: độ cao dòng gọn/vừa/thoáng, ngắt dòng mặc định, **cố định các cột tới cột tiêu đề** khi cuộn ngang,
    số thứ tự (đếm lại mỗi nhóm), kẻ sọc.
  - Độ rộng đi qua biến CSS `--w0…` đặt trên bảng nên kéo mép cột không render lại dòng; ô cố định lặp `--row-bg`.
  - Chưa cấu hình → tiêu đề + các prop đang nằm trên card của view (không có thì 6 prop đầu). Dữ liệu cũ `thumbnail` vẫn đọc được.
  - Danh sách kiểu hiển thị nay ở `lib/display-kinds.ts`; `card/property-panel.tsx` vẫn giữ bản sao riêng (chưa gộp).
- **Trên bảng**: kéo mép tiêu đề cột để đổi độ rộng (hoặc focus tay cầm + ←/→, Shift = bước lớn), lưu ngay;
  **bấm tiêu đề cột** = đưa cột lên đầu sort tăng → giảm → bỏ, các mức sort khác giữ nguyên (cùng `sortConfig` của toolbar).
- Dòng dùng chung link `g-card-link` nên popup ‹ › đi theo thứ tự dòng; nhóm → mỗi nhóm một bảng; "Xem thêm" như card.
- Tab view dạng bảng có icon bảng. View nhân bản/tạo mới từ view bảng giữ dạng bảng.
- ⚠ Dev server đang chạy sẽ báo `reading 'apply'` khi gọi server action mới thêm — restart `next dev` (cùng họ bẫy 4).

### 4.7e PWA cho điện thoại 06/10/2026

- `app/manifest.ts` (standalone, màu canvas sáng `#eeede8`), icon `public/icons/` (any 192/512 + maskable 512) và
  `app/apple-icon.png` — vẽ từ `LogoMark`. `metadata.appleWebApp` để iOS mở toàn màn hình.
- `public/sw.js` **chỉ** thay trang lỗi offline bằng `public/offline.html` cho lượt tải trang (`mode: navigate`).
  Không cache dữ liệu, RSC, server action, ảnh hay `/api` — gallery luôn đọc trực tiếp, bản cũ giả làm bản mới còn tệ hơn.
  Đăng ký trong `components/service-worker.tsx`, **chỉ production** (dev giữ worker qua mỗi lần restart).
- `allowedDevOrigins` cho dải IP LAN + `*.ts.net`: thiếu nó thì điện thoại mở `http://<IP máy>:3000` không hydrate.
- ⚠ Service worker và cài đặt PWA thật trên Android **cần HTTPS**. `http://<IP LAN>` vẫn dùng được như web, iOS
  vẫn "Thêm vào MH chính" được, nhưng không có worker. HTTPS: Tailscale (`tailscale serve`).

### 4.7f Tài khoản nhiều người 07/10/2026 (port từ QuestLog)

Chủ dự án chọn: **nhiều người, y chang QuestLog** (`D:\Workspace\Questlog_Project`, `MasterPlay.Host/Auth`,
`MasterPlay.Web/src/components/AuthScreen.tsx`, `AccountDialog.tsx`). Thay hẳn `APP_PASSWORD`. Cài đặt: `docs/AUTH_SETUP.md`.

- **Supabase Auth** giữ danh tính/mật khẩu/phiên/mã email; `profiles` (+ `account_audit_events`) qua migration
  `20261007000000_accounts`, trigger `auth.users → profiles`. Prisma đọc/ghi `profiles` trực tiếp (QuestLog đi qua PostgREST).
- Đăng ký → **mã 6 số** qua email; đăng nhập bằng **tên đăng nhập hoặc email**; quên mật khẩu (mã → reset ticket 10 phút);
  Google (PKCE, **chuyển trang** thay vì popup + hỏi vòng của QuestLog — popup không chạy trong PWA); tài khoản Google mới
  phải chọn tên đăng nhập; admin bootstrap (`scripts/bootstrap-admin.mjs`) phải đổi mật khẩu tạm.
- Trang **Tài khoản** (nút ở chân thanh bên): đổi tên / email / mật khẩu, mỗi thay đổi xác nhận bằng mã email (reauth ticket
  5 phút, gắn với session), Đăng xuất (chỉ thiết bị này).
- Phiên = 2 cookie HttpOnly (`hallery-session` access token, `hallery-refresh`). `src/proxy.ts` kiểm JWT (JWKS, cục bộ)
  và tự làm mới khi còn < 60 s. `getSession()` (`lib/auth/session.ts`) đọc `profiles` mỗi request → khoá tài khoản có
  hiệu lực ngay.
- **Dữ liệu theo người**: `Workspace.ownerId`. Mọi page / Server Action / route nhận id từ trình duyệt đều kiểm qua
  `lib/auth/access.ts` (`currentOwnerId`, `galleryOf`, `ownsGallery`, `apiOwnerId`). Gallery của người khác = 404.
  Workspace chưa có chủ (chép từ `dev.db`) thuộc về **admin đăng nhập đầu tiên**.
- Cooldown gửi mã, đếm sai mã, giới hạn 10 req/phút/IP và ticket nằm ở Postgres (`AuthThrottle`, `AuthTicket`) —
  serverless không chia sẻ bộ nhớ như Host của QuestLog.
- Không có: MFA, màn quản trị tài khoản, chế độ khách — QuestLog cũng không có hai cái đầu, cái cuối là riêng desktop.

### 4.7g Kiểu cột mới, bảng Category, card theo tỉ lệ ảnh 02–03/11/2026

Chỉ cho **gallery lưu trên Hallery** (native) — gallery Notion không thêm được cột. Không cần migration: cấu hình nằm
trong `NativeProperty.config`, giá trị trong `NativeItem.properties`, cờ bảng Category trong `Gallery.displayConfig`.

- **Màu** (`color`, `lib/color-value.ts`, `components/color-picker.tsx`, `color-swatch.tsx`): 20 màu sáng + màu tuỳ
  chọn (#hex / bảng màu), **mix 2–3 màu** chia ½ hoặc ⅓ trên một vòng tròn (conic-gradient), **cầu vồng**. Vẽ như hạt
  thuỷ tinh (alpha 0.82 + highlight). Giá trị `{mode, colors}`; trong form/mặc định/"lần trước" là một chuỗi
  (`#ff5c5c`, `mix:#a,#b`, `rainbow`, hoặc tên "Đỏ"). Tìm kiếm/lọc/nhóm/trục phân loại đọc theo **tên màu**. Hiển thị:
  chấm + tên / chỉ chấm / pill.
- **Key tự tăng** (`key`, `lib/key-value.ts`, dialog "Quy tắc" ở Cấu trúc): như Auto Number của Lark — dãy phần
  *ký tự cố định* / *ngày tạo* (8 định dạng, giờ Việt Nam) / *số tăng dần* (1–9 chữ số), bắt đầu từ N, **đếm lại theo
  ngày/tháng/năm**. Giá trị `{text, number, scope}`. Thêm cột → đánh số item cũ theo thứ tự tạo. Đổi định dạng → giữ số;
  "Đánh số lại" hoặc đổi kỳ đếm → đánh lại từ đầu (một câu SQL/500 item, không tính là sửa item). Item xoá trả số.
  ⚠ Hai item tạo cùng lúc có thể trùng số (giống `unique_id` cũ — không khoá).
- **Công thức gõ kiểu Notion** (`lib/formula-text.ts` = cú pháp, bộ chạy trong `lib/formula.ts`): node `{k:"expr"}`;
  dialog Công thức có 2 chế độ **Gõ như Notion | Ghép khối** (công thức gõ cũng là một khối "Công thức gõ"). Hỗ trợ
  `prop("…")`, + - * / % ^, == != > <, and/or/not, `? :`, `[list]`, gọi kiểu `x.f()`, `/* */` `//`, và tham chiếu
  `{{notion:block_property:…}}` của Notion (công thức Notion đã chuyển sang được điền sẵn). ~90 hàm: if/ifs/let/lets,
  text (concat, replace(All), test/match regex, substring, split/join, padStart…), số (round/floor/ceil, min/max/sum/mean/
  median…), ngày (dateAdd/Subtract/Between, formatDate kiểu Day.js tiếng Việt, year/month/date/day/week, timestamp),
  list (map/filter/find/some/every/count với `current`/`index`, sort/unique/flat/at…). **Không có now()/today()**
  (giữ quyết định cũ — giá trị chỉ tính khi item đổi). Đổi tên cột → `prop("cũ")` trong công thức gõ tự đổi theo.
  Lỗi cú pháp báo dòng/cột. Regex: trần 200 ký tự mẫu / 5.000 ký tự chữ (chạy trên server khi dựng snapshot).
- **Bảng Category + cột Category** (`lib/category-ref.ts`, `components/category-picker.tsx`): "Tạo database" → loại
  **Bảng Category** (cột mặc định Màu + Mô tả), hoặc bật "Dùng làm bảng Category" ở Cấu trúc. Bảng khác thêm cột
  **Category** → chọn bảng nguồn, **tối đa 2 field hiện kèm**, chọn một/nhiều. Item lưu id; khi dựng snapshot
  (`native-store.buildPage`) id được đổi thành `{id, name, color (cột Màu đầu tiên), fields}` nên card/lọc/nhóm/trục/
  công thức đọc **tên** không cần hỏi bảng kia. Ghi vào bảng Category → **dựng lại snapshot các bảng đang trỏ tới**
  (`rebuildCategoryDependents`, chỉ chạy nếu gallery là bảng Category). Picker: tìm theo tên + field, "Thêm vào bảng
  Category" ngay trong picker. Pill tô theo màu category, bấm mở item trong bảng nguồn. Không tắt được cờ Category khi
  còn cột đang trỏ tới. Mặc định form của cột Category chỉ "trống / như lần trước".
- **Card theo tỉ lệ ảnh** (`cardWidthFactor`, `gridCardWidth` trong `lib/card-layout.ts`, `.gallery-grid` trong
  `globals.css`): thay độ rộng cố định (ngang 1 / extra 1.2 / dọc 0.75) bằng hệ số theo tỉ lệ ảnh trên: `(r/1.78)^0.4`
  → 1:1 ≈ 0.79, 3:4 ≈ 0.71, 2:3 ≈ 0.68, 9:16 ≈ 0.63; ảnh ngang / ảnh cạnh chữ = 1, "rộng hơn" = 1.2. Lưới đổi sang CSS
  grid `auto-fill`: vừa bao nhiêu cột cỡ đó thì vừa, kéo giãn cho **hàng khít mép**. Card dọc tối đa nửa hàng → điện
  thoại vẫn 2 card dọc/hàng. Đo trên trang thử (4 card/hàng, 1430px): ngang 4 · rộng 3 · vuông 5 · dọc 6; điện thoại:
  ngang 1 · vuông/dọc 2. Card Detail: ảnh trên cao tối đa ~68vh (ảnh 9:16 không còn cao quá màn hình).
- **Editor bố cục card**: bỏ 2 popup chọn ảnh/bố cục phải bấm OK → chọn ngay trên cột trái (chiều ảnh, tỉ lệ, 6 bố cục,
  "card rộng hơn"), có dòng "Dọc · 0,71× card ngang"; khay property ghi kiểu bằng tiếng Việt + nút **+** thêm vào ô trống
  đầu tiên; xem trước có ‹ › chuyển item + ngẫu nhiên; bảng phải thành 2 tab **Khung | Property**; phím **Del** bỏ field
  đang chọn, **Esc** bỏ chọn; màu glyph theo accent/dark mode thay vì emerald cứng.
- Kiểm: 24 ca end-to-end tầng lưu trữ trên Postgres thật (PGlite cục bộ, `prisma db push`) + 28 ca công thức; UI xem
  bằng trang thử tạm (đã xoá). **Chưa chạy trên Supabase** vì project đang bị pause (03/11/2026).

### 4.7h Rà soát UX 20/11/2026 — gọn nút, ẩn UI chưa dùng, chuyển động, luồng

Không đổi dữ liệu, schema hay server action nào (trừ thứ tự gọi khi xoá item). Chưa commit.

- **Hộp xác nhận riêng** (`components/confirm-dialog.tsx`: `confirmDialog()` / `confirmDiscard()`, host nằm trong
  `AppChrome`) thay toàn bộ 21 chỗ `window.confirm`. Trả Promise → mọi `requestClose` thành `async`. Câu hỏi phá huỷ
  thì nút đỏ + focus mặc định ở "Huỷ"; Esc chỉ đóng câu hỏi, không đóng popup bên dưới (listener gắn từ lúc app tải,
  vì listener capture trên window chạy theo thứ tự đăng ký). Rời trang cài đặt khi chưa lưu: `lib/use-leave-guard.ts`
  (chặn click, hỏi, rồi bấm lại link) dùng chung cho editor bố cục card và cột bảng.
- **Hoàn tác thay cho hỏi trước**: bỏ gallery vào thùng rác không hỏi nữa, toast có nút **Hoàn tác** (`toast(msg, tone,
  action)`). Xoá hẳn / dọn thùng rác vẫn hỏi.
- **Gọn nút**: thanh view bỏ nút "⋯" — **bấm tab đang mở = menu của view** (Đổi tên / Nhân bản / Dời / Xoá); bấm lần
  hai không còn là đổi tên. Trang chủ bỏ nút "Tìm kiếm" (đã có ở thanh bên + Ctrl K) và nút "Thêm gallery" cạnh tên
  workspace (đã có ô "Thêm gallery" cuối lưới). Thanh bên bỏ link "Kết nối Notion" (còn ở trang chủ và Ctrl K), dòng
  "Thùng rác" chỉ hiện khi thùng có gì. Popup item khi sửa: chỉ còn một cặp Lưu/Huỷ (trên thanh dính); trang item đầy
  đủ vẫn giữ cặp ở cuối form. `components/search-button.tsx` đã xoá.
- **Ẩn UI chưa dùng**: thanh view + công cụ của Gallery **tự trượt đi khi cuộn xuống, hiện lại khi cuộn lên** hoặc khi
  focus vào nó / đang mở menu (`components/auto-hide-bar.tsx`, chỉ từ `md` — nơi thanh này dính). Ô ngày chỉ hiện "Có
  giờ / Có ngày kết thúc" khi đã có ngày. Cấu trúc: nút xoá cột hiện theo dòng đang rê/focus (`.reveal-row` /
  `.reveal-on-row`), phần giải thích kiểu cột gập trong `<details>`. Gợi ý phím (`/`, Ctrl K) ẩn trên màn cảm ứng.
- **Chuyển động** (`globals.css`): token `--ease-arrive` / `--ease-leave`; card vào lần lượt (8 card đầu so le 25ms,
  `backwards` để không khoá hover); trang vào nhẹ (`animate-page-in` ở gốc mỗi trang — không chạy lại khi đổi search
  param, đã đo; cả màn đăng nhập, lỗi, 404, thùng rác); ô gallery ở trang chủ và các bước ở màn chào vào so le
  (`.stagger-in` + `--i`); popup item có hiệu ứng **đóng** và đổi nội dung khi ‹ ›; toast, hộp xác nhận, drawer điện
  thoại (trượt từ trái) đều có hiệu ứng ra. `prefers-reduced-motion` vẫn tắt hết như cũ.
- **Hiệu ứng đóng cho mọi menu và hộp thoại** (`components/exit-ghosts.tsx`, trong `AppChrome`): một MutationObserver
  — khi một `.popover` hoặc scrim hộp thoại (`role="presentation"` + `bg-scrim`) bị gỡ khỏi trang, một bản sao `inert`
  thế đúng chỗ, chạy hiệu ứng ra ~120ms rồi tự xoá. Không phải sửa từng menu. Cái nào đã tự có hiệu ứng ra (mang
  `animate-fade-out`: popup item, hộp xác nhận) thì bỏ qua; popover bị gỡ theo cả trang (điều hướng) cũng bỏ qua.
- **Vạch tiến trình khi chuyển trang** (`components/nav-progress.tsx`): vạch 2px trên đỉnh cửa sổ, chỉ hiện nếu trang
  chưa tới sau 140ms, đầy rồi mờ khi địa chỉ đổi, tự bỏ sau 12s. Bắt click trên `a[href]` cùng origin; điều hướng bằng
  `router.push` (Ctrl K) không có vạch.
- **Tên kiểu property bằng tiếng Việt** ở Hiển thị / Cột bảng / Phân loại (`describePropertyType` nay dùng
  `lib/type-words`): "Chọn nhiều", "Công thức → Số" thay cho `multi_select`, `formula → number`. Trang Phân loại bỏ
  dòng ghi chú "không tốn thêm request".
- **Luồng**: form "Thêm item" **giữ bản nháp** khi bấm ra ngoài / Esc (chấm vàng trên nút; chỉ "Huỷ" mới bỏ), phím
  **N** mở form và đưa con trỏ vào ô đầu, **Ctrl+Enter** thêm, ô **Thêm tiếp** giữ form mở để nhập liên tục (form xoá
  trắng ngay khi ghi xong — để nguyên trong lúc lưới refresh thì dễ Enter lần hai thành item trùng). Lọc: chọn property
  = thêm điều kiện (một bước, như Sắp xếp). Phím **E** trong popup item = Sửa. Esc ở ô tìm trống thì trả bàn phím lại.
- **Sửa lỗi gặp khi kiểm**: xoá item (gallery native) xong hiện trang 404 thay vì về gallery — server trả lời lệnh xoá
  bằng cách render lại đúng trang item vừa mất. Nay **rời item trước rồi mới xoá**; từ popup là `router.back()` nên
  giữ nguyên bộ lọc.
- Kiểm: toàn bộ trên Postgres cục bộ (PGlite) với 36 item mẫu, tài khoản giả, cả màn rộng lẫn 375px — **chưa chạy
  trên Supabase / dữ liệu Notion thật**: ngày 20/11/2026 pooler trả `tenant/user … not found` (project vẫn đang
  pause), nên không ai kiểm được trên dữ liệu thật cho tới khi bật lại. Kéo-thả không bị đụng tới; cảm giác thật của
  hiệu ứng cần người xem (pane của agent không chạy animation giữa các lần chụp).
- **Bắt đầu không cần Notion** (`lib/workspace-kind.ts`, `startWithoutNotion` trong `connect/actions.ts`): màn chào có
  thêm nút phụ "Chưa dùng Notion? Bắt đầu trên Hallery" → tạo một **workspace không token** (`accessToken = ""`, tên
  "Hallery", mỗi tài khoản một cái) → về trang chủ với hộp "Tạo database" mở sẵn (`/?create=<id>`). `hasNotion()` là
  phép thử duy nhất. Với workspace này: hộp tạo database bỏ lựa chọn "Lưu ở" (chỉ Hallery), ô cuối lưới là "Tạo
  gallery" thay cho "Thêm gallery", trang `/workspaces/[id]/pick` hiện "Tạo gallery mới / Kết nối Notion" thay vì báo
  token hỏng, menu "+" của thanh view bỏ "Từ database khác…", menu workspace ghi "Kết nối Notion cho workspace này"
  (chính là luồng kết nối lại — điền token vào, workspace đổi theo tên workspace Notion). `createDatabase` từ chối
  tạo trong Notion khi workspace không có token. Không đổi schema. Đây là thay đổi phạm vi sản phẩm; **chủ dự án đã
  chọn "Giữ" khi được hỏi (20/11/2026)**. Bước "kết nối Notion cho workspace này" chưa thử (cần token Notion thật).
- Kéo-thả: đã thử bằng thao tác chuột thật trong pane (`computer left_click_drag` — dnd-kit nhận, khác với pointer
  event giả lập): đổi thứ tự gallery ở thanh bên, đổi thứ tự mức sắp xếp, kéo field ra khay và kéo lại vào card ở
  editor bố cục, đổi thứ tự cột ở editor cột bảng — cả bốn đều chạy.
- Editor bố cục card chia 3 cột theo **độ rộng của chính nó** (`@container` ở trang, `@4xl:` trong editor) thay vì theo
  cửa sổ: ở cửa sổ ~1024px với thanh bên mở, khung xem trước từng bị bóp còn ~12px; nay xếp dọc.
- Hiệu ứng, phần đo được: mọi keyframe mới chỉ đổi `opacity`/`transform`, dài 110–340ms; đã ép chạy hết từng hiệu ứng
  vào (trang, card, popup, hộp xác nhận, menu) và không phần tử nào kẹt lại ở trạng thái mờ hay lệch.

### 4.8 Data model

```
Workspace          → accessToken (⚠ plaintext, xem mục 5), ownerId (uuid → auth.users)
Profile (profiles) → username, normalized_username, email, role, status, onboarding_state, signup_method, has_password
AuthThrottle       → key, lastSentAt, failures, windowStart, hits   ·   AuthTicket → hash, kind, userId, sessionId, expiresAt
Gallery            → notionDatabaseId, notionDataSourceId, displayConfig(JSON), autoAdded, parentGallery
GalleryNotionCache → dataSourceJsonBr, queryJsonBr (JSON nén brotli, ~22× nhỏ hơn), freshUntil/staleUntil (tươi 60s, phục vụ cũ tới 24h)
                     dataSourceJson/queryJson: bản text cũ, không còn đọc — chờ chủ dự án duyệt xoá cột
PropertyConfig     → notionPropertyId/Name/Type, resolvedType, displayConfig(JSON),
                     detailDisplayConfig(JSON), sortOrder, disabled, isMissing
CategoryAxis       → notionPropertyId, sourceType, sortOrder
PageImageCache     → notionPageId, imageUrl, expiresAt, storedFile, thumbnailFile, cardFile, detailFile, thumbnailSource
                     (pruning xoá tên file khỏi dòng trước khi xoá file → dòng luôn đúng, không cần hỏi Storage)
CoverPosition      → galleryId + notionPageId, posX, posY
```

`Gallery.displayConfig` chứa: `coverAspect`, `coverRatio`, `coverSource`, `cardsPerRow`, `randomPick`,
`card`, `detailCard`, `detailWidth`, `detailCoverAspect/Ratio`, `viewType`, `table`,
`formCard`, `formDefaults`, `formLastValues`, `formCoverTarget`, `formCoverAspect/Ratio`, `categoryTable` (native).

**Đã xoá:** `Gallery.detailLayout`, model `LayoutTemplate`, `PropertyConfig.hidden` (đổi tên thành `disabled`).

---

## 5. Nợ kỹ thuật & rủi ro đã biết

- **Token Notion lưu plaintext trong Postgres** (Supabase mã hoá ổ đĩa, nhưng ai có quyền DB đọc được). RLS chặn Data API.
- **Tài khoản chưa chạy thật lần nào** (07/10/2026): build/lint sạch, đã kiểm luồng chặn khi chưa cấu hình và bước
  Google start/callback với cấu hình giả; đăng ký/đăng nhập/mã email cần project Supabase thật. Thiếu Supabase thì app khoá.
- **Ảnh bìa `/api/covers/<pageId>` chỉ đòi đăng nhập, không kiểm chủ** — cache ảnh dùng chung theo id trang Notion (UUID).
- **SMTP riêng là bắt buộc** cho người dùng khác: bộ gửi mặc định của Supabase chỉ gửi cho thành viên project.
- **Trần crawl 2.500 dòng** (`MAX_PAGES × PAGE_SIZE`). DB lớn hơn sẽ bị cắt, `has_more` ở lại true.
  Nâng `MAX_PAGES` lên 100 là lấy lại mức 5.000 — **đang chờ chủ dự án quyết**.
- **Relation**: nay đã có DB thật có relation — "Hentai Gallery" (workspace "Vynne's Space") với "Chapters Data"
  tự trỏ về chính nó; hiển thị relation đã kiểm trên dữ liệu đó. Trục Relation cho Category vẫn chưa làm.
  Streak (Phase 4) vẫn tạm dừng.
- **HalleryTest** (workspace "Second Brain") hiện **không còn được share** với integration — mở gallery ra màn
  "Database chưa được chia sẻ". Không phải bug.
- **3 workspace "Second Brain" trùng** (cùng token, cùng bot id) — chủ dự án chọn **giữ nguyên** (06/10/2026);
  chỉ sửa để không phát sinh thêm. Gỡ được từ trang chủ nếu muốn.
- **Chưa có polling/webhook** — dữ liệu chỉ refresh khi cache 60s hết hạn hoặc sau khi Hallery ghi.
- **Chưa phát hiện xung đột** khi Notion và Hallery sửa cùng field.
- **Kéo-thả chưa verify tự động được.** dnd-kit bỏ qua synthetic pointer event. Logic sắp xếp thì tách ra
  hàm thuần (`moveItem`) và test được; còn động tác kéo cần người thật thử.
- **IntersectionObserver không chạy khi document bị ẩn.** Trong môi trường agent, Browser pane không composite
  (`visibilityState: "hidden"`, `requestAnimationFrame` không fire) nên **ảnh card không bao giờ tải**.
  Đây là giới hạn môi trường, **không phải bug app** — đừng đi sửa.
- **S3 của Notion có lúc không truy cập được** từ máy dev. Khi đó không tải được ảnh về.
- Tính năng **sync ảnh vào cover Notion hàng loạt** đã xây rồi **bị gỡ theo yêu cầu** (4 API call/page,
  3–5 phút cho 90 item). **Đừng dựng lại nếu không được yêu cầu rõ.** Lưu ý phân biệt: upload ảnh trong
  form Phase 6 là chuyện khác — 2 call cho **một** item, đúng lúc người dùng chủ động thêm.
- **4 page test còn trong Notion thật** do phiên 19/08 tạo, DB từ 90 lên 94 item:
  `ZZZ Hallery test item`, `ZZZ Hallery test anh`, `ZZZ Hallery test content`, và một page **không tiêu đề**
  (`3c1ece5c-cb10-817c-935a-e1b12208d14b`) lọt vào do bug đã sửa. Chờ chủ dự án cho phép archive.
- **Cấu hình gallery "Game Station" đang ở trạng thái test**, không phải lựa chọn của chủ dự án:
  cover tròn, bố cục ảnh-trái/phải, layout form do agent ghi thẳng vào DB.

---

## 6. Roadmap còn lại

**Phase 4 — Streak & Native button** ⏸ tạm dừng
Spec đã chốt lại và **khác CONTEXT cũ**: streak tính trên **bảng được relation tới** (bảng đó chính là lịch sử),
không cần bảng phụ. Đếm theo **ngày liên tiếp**, thiếu ngày là đứt; hiện **cả chuỗi hiện tại lẫn kỷ lục**;
mốc màu do người dùng nhập.
**Button property của Notion là ngõ cụt** — API trả `button: EmptyObject`, không đọc được hành động, không có
endpoint kích hoạt. Chủ dự án chọn làm **native button** của Hallery (chỉ ghi giá trị).

**Phase 5** ✅ trừ trục Relation cho Category.

**Phase 6** ✅.

**Phase 7 — Nav bar & workspace** — phần lớn ✅ (tìm kiếm toàn workspace = Ctrl+K, thùng rác có xoá hẳn, đổi tên)
Multi-gallery, nhóm, sub-gallery, thùng rác, tìm kiếm toàn workspace, kéo-thả sắp xếp.
Một phần đã làm trước ở `92a5372`: thêm gallery thì tự kéo theo bảng trong relation, 2 cấp, ẩn khỏi dashboard
(`Gallery.autoAdded`), vào qua popup "Bảng liên kết". **Chưa verify.**

**Phase 8 — Cá nhân hoá & vận hành** — sáng/tối, 5 màu nhấn và sync status ✅ (`0bf1c23`); còn lại VN/EN,
giao diện kính, write queue/retry, backup, mã hoá token.
VN/EN, sáng/tối, 5 màu prefix (xanh lá `#4B8B60` mặc định, xanh dương `#0055DA`, teal `#76ABAE`,
hồng `#F5788B`, cam `#F7A00A`), giao diện kính. Cộng: sync status, write queue/retry,
backup dữ liệu Hallery-only, **mã hoá integration token**.

**Phase 9 — Mở rộng (không bắt buộc MVP)**
Multi-user permission, chia sẻ view, thông báo streak/deadline.

---

## 7. Cách làm việc mong đợi

- **Verify trên dữ liệu Notion thật, không chỉ build sạch.** Có database thật "Game Station".
  Đọc DB nhanh không cần chạy app:
  Supabase dashboard → SQL Editor, hoặc `npx prisma studio`. (`dev.db` cũ chỉ còn là bản gốc để chép sang —
  `scripts/copy-sqlite-to-supabase.mjs`.)
  Kiểm HTML server trả về khi Browser pane không dùng được:
  ```js
  const html = await (await fetch("http://localhost:3000/galleries/<id>")).text();
  ```
- **Cẩn thận với phép thử của chính mình.** Đã có ba lần đo sai liên tiếp rồi suýt báo nhầm là bug:
  tìm chuỗi hiển thị (`4/5`) thay vì giá trị thô, và tưởng một giá trị chỉ nằm ở một prop trong khi nó nằm ở bốn.
  Soi thẳng vào snapshot trước khi kết luận code sai.
- **Luôn chạy `npm run build` và `npm run lint`** trước khi báo xong.
- **Không tự ý ghi vào Notion thật** ngoài phạm vi được yêu cầu. Cần test ghi thì làm trên 1 page, nói rõ page
  nào, và **hỏi trước khi xoá**. Notion API chỉ archive được chứ không xoá vĩnh viễn.
- **Commit theo từng tính năng hoàn chỉnh**, message giải thích *tại sao*.
- Chủ dự án trả lời ngắn, hay đổi hướng giữa chừng, và kiểm tra kỹ. **Nếu định bỏ bớt thứ gì họ đã có, phải hỏi
  hoặc báo rõ.** Tính năng có điểm yếu (nặng, không hiển thị được, phá ranh giới kiến trúc) thì nói thẳng kèm
  số đo, đừng làm xong mới báo.
- **Hỏi khi mô tả có hai cách hiểu.** Phiên 19/08 đoán sai ba lần (bỏ ảnh bìa ở Card Detail, hình tròn là hướng
  thứ tư, "bỏ phần ảnh bìa" là bỏ màn nào) — mỗi lần đều phải làm lại. Một câu hỏi rẻ hơn một lần dựng lại.
