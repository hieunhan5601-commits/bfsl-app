// Service worker của bfsl.bloodflame.app: cất game (/choi/) trong máy để mở nhanh và chơi được khi mất mạng. Thiết kế: docs/WEB.md mục 11.4.
// Bản cũ (tới 0.29) lấy bản cũ từ bộ đệm rồi tự nạp lại trang, nên đã bị gỡ. Bản này tránh đúng lỗi đó:
// - Gói dữ liệu index.vNNN.pck mang số bản trong tên, không bao giờ đổi: có trong bộ đệm thì dùng, chưa có thì tải, cất, xoá gói bản cũ.
//   Gói vá va.vNNN.pck (docs/GOI-NEN-VA.md) cất và dọn riêng: trang tải gói vá kèm gói nền là một index.vNNN.pck của bản trước,
//   nên dọn gói vá cũ không được đụng tới gói nền và ngược lại.
// - Máy chạy index.wasm gọi kèm dấu nội dung ?h=… (tools/pck_name.py): trùng dấu thì lấy trong máy, khác dấu thì tải, cất, xoá bản cũ.
//   GitHub Pages đánh ETag theo giờ đẩy trang, nên hỏi mạng thì bản nào cũng tải lại 10 MB dù máy chạy không đổi.
// - Mọi tệp khác của game (index.html, index.js, version.txt, hình): hỏi mạng trước. Trình duyệt tự hỏi lại bằng ETag,
//   tệp không đổi thì không tải lại. Mất mạng mới lấy bộ đệm. Không bao giờ tự nạp lại trang: nút CẬP NHẬT trong game lo việc đó.
// - Trang web (ngoài /choi/) không đụng tới.
const CACHE = 'bfsl-choi-1';
const PCK_RE = /\/index\.v\d+\.pck$/;
const VA_RE = /\/va\.v\d+\.pck$/;
const WASM_RE = /\/index\.wasm$/;
const GAME = new URL('choi/', self.registration.scope).pathname;      // '/choi/' trên bfsl.bloodflame.app; đường dẫn tương đối để chạy thử được ở thư mục con
const CDN = 'https://bfsl-goi.bloodflame.workers.dev';      // kho R2 phát gói dữ liệu (tools/deploy_cdn.sh)

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || req.headers.has('range')) return;
  const u = new URL(req.url);
  const re = PCK_RE.test(u.pathname) ? PCK_RE : VA_RE.test(u.pathname) ? VA_RE : null;
  if (u.origin === CDN && re) { e.respondWith(pack(req, u, re)); return; }
  if (u.origin !== self.location.origin || !u.pathname.startsWith(GAME)) return;
  if (WASM_RE.test(u.pathname) && u.searchParams.has('h')) { e.respondWith(wasm(req, u)); return; }
  e.respondWith(re ? pack(req, u, re) : fresh(req, u));
});

// gói dữ liệu, gói vá: bộ đệm trước; re là loại gói để dọn bản cũ cùng loại
async function pack(req, u, re) {
  const c = await caches.open(CACHE);
  const key = u.origin + u.pathname;
  // cùng một gói có thể đã cất từ GitHub (trước khi chuyển sang R2) hoặc từ R2: tên có số bản nên bản nào cũng dùng được
  const name = u.pathname.slice(u.pathname.lastIndexOf('/') + 1);
  for (const k of [key, self.location.origin + GAME + name, CDN + '/' + name]) {
    const hit = await c.match(k);
    if (hit) {
      prune(c, re, k);
      return hit;
    }
  }
  const res = await fetch(req);
  if (res.status === 200) c.put(key, res.clone()).then(() => prune(c, re, key)).catch(() => {});
  return res;
}

// xoá các bản khác cùng loại (gói, máy chạy), chỉ giữ keep. Chạy cả khi lấy được từ bộ đệm: trang đóng hay chuyển đi lúc đang cất
// một gói 100 MB thì bước dọn sau khi cất không kịp chạy, gói cũ nằm lại tới bản sau (gặp 07/12/2026: gói 1.0.34 110 MB còn sót).
function prune(c, re, keep) {
  c.keys()
    .then((ks) => Promise.all(ks.filter((k) => re.test(new URL(k.url).pathname) && k.url !== keep).map((k) => c.delete(k))))
    .catch(() => {});
}

// máy chạy: bộ đệm trước, theo dấu nội dung
async function wasm(req, u) {
  const c = await caches.open(CACHE);
  const key = u.origin + u.pathname + '?h=' + u.searchParams.get('h');
  const hit = await c.match(key);
  if (hit) {
    prune(c, WASM_RE, key);
    return hit;
  }
  const res = await fetch(req);
  // xoá máy chạy dấu cũ và bản cất không dấu của sw cũ (cùng đường dẫn, không có ?h=)
  if (res.status === 200) c.put(key, res.clone()).then(() => prune(c, WASM_RE, key)).catch(() => {});
  return res;
}

// tệp khác: mạng trước; chỉ ghi lại bộ đệm khi tệp thật sự đổi (ETag khác), để máy chạy 40 MB không bị ghi lại mỗi lần mở
async function fresh(req, u) {
  const c = await caches.open(CACHE);
  const key = u.origin + u.pathname;
  try {
    const res = await fetch(req);
    if (res.status === 200) {
      const old = await c.match(key);
      const tag = res.headers.get('etag') || res.headers.get('last-modified') || '';
      if (!old || !tag || (old.headers.get('etag') || old.headers.get('last-modified') || '') !== tag) {
        c.put(key, res.clone()).catch(() => {});
      }
    }
    return res;
  } catch (err) {
    const hit = await c.match(key);
    if (hit) return hit;
    throw err;
  }
}
