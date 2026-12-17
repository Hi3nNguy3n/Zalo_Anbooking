// Giao diện web cục bộ: node web.js rồi mở http://127.0.0.1:3900
import http from "http";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import { createStore } from "./store.js";
import { createZalo } from "./zalo.js";
import { analyze, runClaude } from "./analyze.js";
import { syncSheet, pushProducts, toCsv, isSheetUrl } from "./sheet.js";
import { createProducts, sheetIds } from "./products.js";
import { createRooms, fromProducts, COLUMNS as ROOM_COLUMNS } from "./rooms.js";
import { COLUMNS as PRODUCT_COLUMNS } from "./products.js";
import { createCompare } from "./compare.js";
import { writeXlsx } from "./xlsxwrite.js";
import { isUpcoming } from "./dates.js";

const here = path.dirname(fileURLToPath(import.meta.url));

function cleanSettings(body, current) {
  const patch = {};
  if (Array.isArray(body.groups)) patch.groups = body.groups.map((g) => ({ id: String(g.id), name: String(g.name) }));
  if (typeof body.instruction === "string") patch.instruction = body.instruction.slice(0, 4000);
  if (Array.isArray(body.columns)) {
    const reserved = ["record_id", "thoi_gian", "nhom", "tin_goc", "synced", "msg_ids"];
    const keys = body.columns.map((c) => c.key);
    if (!keys.length || new Set(keys).size !== keys.length || keys.some((k) => !/^[a-z][a-z0-9_]{0,39}$/.test(k) || reserved.includes(k)))
      throw new Error("Tên cột: chữ thường không dấu, số, gạch dưới; không trùng và không dùng tên hệ thống");
    patch.columns = body.columns.map((c) => ({ key: c.key, desc: String(c.desc || "") }));
  }
  if (typeof body.model === "string") {
    if (!/^[\w.\-]{0,60}$/.test(body.model)) throw new Error("Tên model không hợp lệ");
    patch.model = body.model;
  }
  if (body.autoMinutes !== undefined) patch.autoMinutes = Math.max(0, Math.floor(Number(body.autoMinutes) || 0));
  if (typeof body.sheetUrl === "string") {
    if (body.sheetUrl && !isSheetUrl(body.sheetUrl)) throw new Error("URL phải có dạng https://script.google.com/macros/s/…/exec");
    patch.sheetUrl = body.sheetUrl;
  }
  if (body.sheetToken) patch.sheetToken = String(body.sheetToken);
  return patch;
}

export function createApp({
  dataDir = path.join(here, "..", "data"),
  sessionFile = path.join(here, "zalo_session.json"),
  runner = runClaude,
  fetchFn = fetch,
  ZaloClass,
} = {}) {
  const store = createStore(dataDir);
  const zalo = createZalo({
    sessionFile,
    ZaloClass,
    onMessage: (m) => {
      if (store.settings.groups.some((g) => g.id === m.groupId)) store.addMessage(m);
    },
  });

  const job = { running: false, message: "", at: null };
  async function runJob() {
    if (job.running) return;
    job.running = true;
    job.message = "Đang phân tích…";
    try {
      const a = await analyze(store, runner);
      const s = await syncSheet(store, fetchFn);
      job.message = `Đã đọc ${a.processed} tin, thêm ${a.added} dòng, đẩy ${s.synced} dòng lên Sheet. ${s.skipped || ""}`;
    } catch (err) {
      job.message = `Lỗi: ${err.message}`;
    } finally {
      job.running = false;
      job.at = Date.now();
    }
  }
  const timer = setInterval(() => {
    const minutes = store.settings.autoMinutes;
    if (minutes && Date.now() - (job.at || 0) >= minutes * 60_000) runJob();
  }, 30_000);
  timer.unref();

  // Tải tin cũ + tin ghim của một nhóm đang theo dõi. Một phần lỗi thì phần kia vẫn được lưu.
  async function load(groupId, pages = 4) {
    if (!store.settings.groups.some((g) => g.id === groupId)) throw new Error("Hãy tick theo dõi nhóm này trước");
    const result = { added: 0, pins: 0, errors: [] };
    try {
      for (const m of await zalo.history(groupId, Math.min(Math.max(Number(pages) || 1, 1), 20)))
        if (store.addMessage(m)) result.added++;
    } catch (err) {
      result.errors.push(`Tin cũ: ${err.message}`);
    }
    try {
      const pins = await zalo.pins(groupId);
      store.savePins(groupId, pins);
      result.pins = pins.length;
      for (const p of pins) {
        // Tin ghim trỏ tới tin đã lưu thì không phân tích lần nữa
        const duplicate = p.sourceId && store.hasMessage(p.sourceId);
        if (store.addMessage(p) && duplicate) store.markAnalyzed([p.id]);
      }
    } catch (err) {
      result.errors.push(`Tin ghim: ${err.message}`);
    }
    return result;
  }

  async function runSync(days) {
    if (job.running) return;
    job.running = true;
    job.message = "Đang đồng bộ: mở Zalo trên điện thoại và bấm xác nhận…";
    try {
      const list = await zalo.sync(store.settings.groups.map((g) => g.id), days, (p) => {
        if (p.type === "messages") job.message = `Đang nhận tin từ điện thoại… ${p.conversations}/${p.totalConversations} hội thoại`;
      });
      const added = list.filter((m) => store.addMessage(m)).length;
      job.message = `Đồng bộ xong: nhận ${list.length} tin của các nhóm đang theo dõi, ${added} tin mới hoặc được bổ sung.`;
    } catch (err) {
      job.message = `Lỗi đồng bộ: ${err.message}`;
    } finally {
      job.running = false;
    }
  }

  const products = createProducts({ dir: dataDir, runner, fetchFn });
  // Link Google Sheet trong tin ghim của các nhóm đang theo dõi
  const pinnedSheets = () => sheetIds(store.settings.groups.flatMap((g) => (store.pins[g.id] || []).map((p) => p.text)));
  async function runProducts() {
    if (products.state.running) return;
    const ids = pinnedSheets();
    if (!ids.length) {
      products.state.message = "Không thấy link Google Sheet nào trong tin ghim. Bấm Tải tin ghim trước.";
      return;
    }
    await products.run(ids, store.settings.model);
    try {
      const r = await pushProducts(store.settings, productRows(), products.headers, fetchFn);
      products.state.message += r.skipped ? ` ${r.skipped}: dùng Tải CSV.` : ` Đã ghi ${r.synced} dòng vào tab SanPham.`;
    } catch (err) {
      products.state.message += ` Lỗi ghi Sheet: ${err.message}`;
    }
  }

  const rooms = createRooms({ dir: dataDir, store, runner });
  // Chỉ lấy từ hôm nay trở đi
  const productRows = () => products.rows().filter((r) => isUpcoming(r.khoi_hanh));
  const futureRooms = () => rooms.rows().filter((r) => isUpcoming(r.ngay));
  const roomRows = () => [...futureRooms(), ...fromProducts(productRows())];
  async function runRooms() {
    if (rooms.state.running) return;
    await rooms.run(store.settings.model);
    try {
      const r = await pushProducts(store.settings, roomRows(), rooms.headers, fetchFn, "Phong");
      rooms.state.message += r.skipped ? ` ${r.skipped}: dùng Tải CSV.` : ` Đã ghi ${r.synced} dòng vào tab Phong.`;
    } catch (err) {
      rooms.state.message += ` Lỗi ghi Sheet: ${err.message}`;
    }
  }

  const compare = createCompare({ dir: dataDir, runner, fetchFn });
  // Đối tác nào ghim link nào
  const sheetsOf = (groupId) => sheetIds((store.pins[groupId] || []).map((p) => p.text));
  function runCompare() {
    const { groups, model } = store.settings;
    const b = groups.find((g) => sheetsOf(g.id).length); // bên có file giá
    const a = groups.find((g) => g !== b && rooms.rows().some((r) => r.nguon === g.name)); // bên đăng quỹ phòng
    if (!a || !b) return void (compare.state.message = "Cần một nhóm có file giá ghim và một nhóm khác đã có dữ liệu phòng từ tin nhắn.");
    compare.run({ rooms: futureRooms().filter((r) => r.nguon === a.name), sheetIds: sheetsOf(b.id), nameA: a.name, nameB: b.name, model });
  }

  function report() {
    const { rows, nameA, nameB } = compare.result();
    const table = (name, cols, data) => ({ name, rows: [cols.map((c) => c[1]), ...data.map((r) => cols.map((c) => r[c[0]] ?? ""))] });
    const tabs = [
      table("Chọn đối tác", [["khach_san", "Khách sạn"], ["hang_phong", "Hạng phòng"], ["ngay", "Ngày"], ["mua", "Mùa"], ["gia_a", `Giá ${nameA || "A"}`], ["gia_b", `Giá ${nameB || "B"}`], ["chon", "Nên chọn"], ["chenh_lech", "Chênh lệch"], ["chac_chan", "Độ tin cậy"], ["khac_biet", "Điều kiện khác nhau"]], rows),
    ];
    const all = productRows();
    store.settings.groups.forEach((g, i) => {
      const prefix = `${i + 1}. ${g.name.replace(/[^\p{L}\p{N} ]/gu, "").trim()}`;
      const fromMessages = futureRooms().filter((r) => r.nguon === g.name);
      const ids = sheetsOf(g.id);
      const fromSheets = all.filter((r) => ids.some((id) => r.nguon.endsWith(id)));
      tabs.push(table(`${prefix.slice(0, 22)} - phòng`, [...ROOM_COLUMNS.map((c) => [c.key, c.key]), ["cap_nhat", "ngay_dang"]], fromMessages));
      if (ids.length) tabs.push(table(`${prefix.slice(0, 22)} - file`, [["tab", "tab"], ...PRODUCT_COLUMNS.map((c) => [c.key, c.key])], fromSheets));
    });
    return writeXlsx(tabs);
  }

  const publicSettings = () => {
    const { sheetToken, ...rest } = store.settings;
    return { ...rest, hasSheetToken: Boolean(sheetToken) };
  };

  const routes = {
    "GET /api/state": () => ({ zalo: zalo.state, job, settings: publicSettings(), hasSession: zalo.hasSession(),
      counts: Object.fromEntries(store.settings.groups.map((g) => [g.id, store.messagesOf(g.id).filter((m) => !m.id.startsWith("pin-")).length])) }),
    "GET /api/groups": () => zalo.groups(),
    "GET /api/messages": (_, url) => store.messagesOf(url.searchParams.get("group")).filter((m) => !m.id.startsWith("pin-")).slice(-1000)
      .map((m) => ({ ...m, analyzed: store.analyzed.has(m.id) })),
    "GET /api/pins": (_, url) => store.pins[url.searchParams.get("group")] || [],
    "POST /api/load": (body) => load(String(body.group), body.pages),
    "GET /api/records": () => store.records.slice().reverse(),
    "POST /api/login": () => void zalo.loginQR(),
    "POST /api/reconnect": () => void zalo.resume(),
    "POST /api/logout": () => zalo.logout(),
    "POST /api/settings": (body) => {
      const patch = cleanSettings(body, store.settings);
      store.saveSettings(patch);
      if (patch.groups) zalo.refreshOld();
      return publicSettings();
    },
    "POST /api/sync": (body) => void runSync(Math.min(Math.max(Math.floor(Number(body.days)) || 7, 1), 90)),
    "GET /api/products": () => {
      const rows = productRows();
      return { ...products.state, sheets: pinnedSheets(), total: rows.length, rows: rows.reverse() };
    },
    "POST /api/products": () => void runProducts(),
    "POST /api/products/stop": () => void products.stop(),
    "GET /api/rooms": () => ({ ...rooms.state, rows: roomRows() }),
    "POST /api/rooms": () => void runRooms(),
    "GET /api/compare": () => ({ ...compare.state, ...compare.result() }),
    "POST /api/compare": () => runCompare(),
    "POST /api/analyze": () => void runJob(),
  };

  const statics = { "/": ["index.html", "text/html"], "/app.js": ["app.js", "text/javascript"] };

  const server = http.createServer(async (req, res) => {
    const send = (code, type, body) => {
      res.writeHead(code, {
        "Content-Type": type.includes("openxml") ? type : `${type}; charset=utf-8`,
        "Cache-Control": "no-store",
        "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:",
      });
      res.end(body);
    };
    try {
      // Chỉ nhận đúng host cục bộ (chống DNS rebinding) và POST từ chính trang này (chống CSRF)
      const host = req.headers.host || "";
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return send(403, "text/plain", "forbidden");
      if (req.method === "POST") {
        const { origin } = req.headers;
        if ((origin && origin !== `http://${host}`) || !req.headers["content-type"]?.startsWith("application/json"))
          return send(403, "text/plain", "forbidden");
      }
      const url = new URL(req.url, `http://${host}`);
      if (req.method === "GET" && statics[url.pathname]) {
        const [name, type] = statics[url.pathname];
        return send(200, type, fs.readFileSync(path.join(here, "public", name)));
      }
      if (req.method === "GET" && url.pathname === "/api/export.csv") {
        res.setHeader("Content-Disposition", 'attachment; filename="zalo.csv"');
        return send(200, "text/csv", toCsv(store.records, store.settings.columns));
      }
      if (req.method === "GET" && url.pathname === "/api/products.csv") {
        res.setHeader("Content-Disposition", 'attachment; filename="bang-gia.csv"');
        return send(200, "text/csv", toCsv(productRows(), [], products.headers));
      }
      if (req.method === "GET" && url.pathname === "/api/rooms.csv") {
        res.setHeader("Content-Disposition", 'attachment; filename="du-lieu-phong.csv"');
        return send(200, "text/csv", toCsv(roomRows(), [], rooms.headers));
      }
      if (req.method === "GET" && url.pathname === "/api/report.xlsx") {
        res.setHeader("Content-Disposition", 'attachment; filename="tong-hop-doi-tac.xlsx"');
        return send(200, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", report());
      }
      const route = routes[`${req.method} ${url.pathname}`];
      if (!route) return send(404, "text/plain", "not found");
      let raw = "";
      req.setEncoding("utf-8");
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 100_000) return send(413, "text/plain", "too large");
      }
      const result = await route(raw ? JSON.parse(raw) : {}, url);
      send(200, "application/json", JSON.stringify(result ?? { ok: true }));
    } catch (err) {
      send(400, "application/json", JSON.stringify({ error: err.message }));
    }
  });
  server.on("close", () => clearInterval(timer));
  return { server, store, zalo, job, products };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  dotenv.config({ path: path.join(here, "..", ".env") });
  const port = Number(process.env.WEB_PORT || 3900);
  const { server, zalo } = createApp();
  server.listen(port, "127.0.0.1", () => {
    console.log(`Mở http://127.0.0.1:${port}`);
    zalo.resume();
  });
}
