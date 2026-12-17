// Đẩy dữ liệu lên Google Sheet qua Apps Script Web App (xem apps_script.gs), và xuất CSV.

// Chặn công thức chèn từ tin nhắn (=IMPORTXML(...), v.v.)
export const safeCell = (v) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

export function headersOf(records, columns) {
  const keys = new Set(["record_id", "thoi_gian", "nhom", ...columns.map((c) => c.key)]);
  records.forEach((r) => Object.keys(r).forEach((k) => keys.add(k)));
  keys.delete("synced");
  keys.delete("tin_goc");
  return [...keys, "tin_goc"];
}

export function toCsv(records, columns, headers = headersOf(records, columns)) {
  const cell = (v) => `"${safeCell(String(v ?? "")).replaceAll('"', '""')}"`;
  const lines = [headers, ...records.map((r) => headers.map((h) => r[h]))];
  return "\uFEFF" + lines.map((l) => l.map(cell).join(",")).join("\r\n");
}

export const isSheetUrl = (url) => /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url);

// Ghi toàn bộ bảng giá vào tab riêng (thay nội dung cũ)
export async function pushProducts(settings, rows, headers, fetchFn = fetch, sheet = "SanPham") {
  if (!settings.sheetUrl) return { skipped: "Chưa cấu hình Google Sheet" };
  await postSheet(settings, { sheet, replace: true, headers, rows: rows.map((r) => headers.map((h) => String(r[h] ?? ""))) }, fetchFn);
  return { synced: rows.length };
}

async function postSheet({ sheetUrl, sheetToken }, payload, fetchFn) {
  const res = await fetchFn(sheetUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: sheetToken, ...payload }),
    signal: AbortSignal.timeout(120_000),
  });
  const body = await res.json().catch(() => null);
  if (!body?.ok) throw new Error(`Google Sheet từ chối: ${body?.error || `HTTP ${res.status} (kiểm tra quyền "Anyone" của Web App)`}`);
}

export async function syncSheet(store, fetchFn = fetch) {
  const { sheetUrl, columns } = store.settings;
  const pending = store.records.filter((r) => !r.synced);
  if (!pending.length) return { synced: 0 };
  if (!sheetUrl) return { synced: 0, skipped: "Chưa cấu hình Google Sheet" };

  const headers = headersOf(pending, columns);
  await postSheet(store.settings, { headers, rows: pending.map((r) => headers.map((h) => String(r[h] ?? ""))) }, fetchFn);
  pending.forEach((r) => (r.synced = true));
  store.saveRecords();
  return { synced: pending.length };
}
