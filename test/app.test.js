import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../zalo_bridge/web.js";
import { toCsv } from "../zalo_bridge/sheet.js";

// Zalo giả: ghi lại mọi hàm được gọi trên api để chắc chắn không có thao tác gửi
const calls = [];
const listener = Object.assign(new EventEmitter(), {
  start() { this.emit("connected"); this.emit("cipher_key"); },
  stop() {},
  requestOldMessages() { calls.push("requestOldMessages"); },
});
const fakeApi = new Proxy({
  listener,
  getAllGroups: async () => ({ gridVerMap: { g1: "1" } }),
  getCloudMessage: async (_, cursor) => cursor
    ? { groupMsgs: [msg("10", "g1", "cũ hơn")], hasMore: 0 }
    : { groupMsgs: [msg("11", "g1", "cũ")], hasMore: 1, lastMsgId: "11" },
  getListBoard: async () => ({ items: [
    { boardType: 2, data: { id: "p1", createTime: 5, params: { title: "giá phòng", senderName: "Chủ" } } },
    { boardType: 2, data: { id: "p2", createTime: 6, params: { title: "lặp", global_msg_id: 11 } } },
    { boardType: 3, data: {} },
  ] }),
  getOwnId: () => "me",
  getGroupMembersInfo: async () => ({ profiles: { u9: { displayName: "Hoa" } } }),
  syncMessages: async () => ({ conversations: [
    { type: 1, threadId: "g1", messages: [{ msgId: "0", cliMsgId: "7", uidFrom: "u9", ts: 9, content: '{"title":"bảng giá"}' }] },
    { type: 0, threadId: "u5", messages: [{ msgId: "88", uidFrom: "u5", ts: 9, content: "riêng tư" }] },
  ] }),
  getGroupInfo: async () => ({ gridInfoMap: { g1: { name: "Nhóm A", totalMember: 3 } } }),
}, { get: (t, k) => { if (k !== "listener" && k !== "then") calls.push(k); return t[k]; } });
class FakeZalo { async login() { return fakeApi; } }

const msg = (id, threadId, content, type = 1) => ({
  type, threadId, isSelf: false,
  data: { msgId: id, uidFrom: "u1", dName: "Lan", ts: String(1700000000000 + Number(id)), content, msgType: "webchat" },
});

test("thu thập nhóm đã chọn, phân tích, đẩy sheet, không gửi gì lên Zalo", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zalo-"));
  const sessionFile = path.join(dir, "session.json");
  fs.writeFileSync(sessionFile, "{}");
  const prompts = [];
  let failSheet = true;
  const posted = [];
  const app = createApp({
    dataDir: path.join(dir, "data"), sessionFile, ZaloClass: FakeZalo,
    runner: async ({ prompt }) => {
      prompts.push(prompt);
      return [{ khach: "Lan", sdt: "0901234567", tom_tat: "=HACK()", msg_ids: ["1", "bịa"] }];
    },
    fetchFn: async (_, init) => {
      if (failSheet) return { status: 500, json: async () => { throw new Error(); } };
      posted.push(JSON.parse(init.body));
      return { status: 200, json: async () => ({ ok: true }) };
    },
  });
  await new Promise((r) => app.server.listen(0, "127.0.0.1", r));
  t.after(() => { app.server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const post = (p, body, headers = {}) => fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  const done = async () => { while (app.job.running) await new Promise((r) => setTimeout(r, 5)); };

  await app.zalo.resume();
  assert.equal(app.zalo.state.status, "online");
  assert.deepEqual((await (await fetch(base + "/api/groups")).json()).map((g) => g.name), ["Nhóm A"]);

  assert.equal((await post("/api/settings", { groups: [] }, { Origin: "http://evil.example" })).status, 403);
  assert.equal((await post("/api/settings", { sheetUrl: "http://evil.example" })).status, 400);
  assert.equal((await post("/api/settings", { columns: [{ key: "synced" }] })).status, 400);
  const saved = await (await post("/api/settings", {
    groups: [{ id: "g1", name: "Nhóm A" }], sheetToken: "bimat",
    sheetUrl: "https://script.google.com/macros/s/abc/exec",
  })).json();
  assert.equal(saved.sheetToken, undefined);

  assert.equal((await post("/api/load", { group: "g2" })).status, 400);
  assert.deepEqual(await (await post("/api/load", { group: "g1" })).json(), { added: 2, pins: 2, errors: [] });
  assert.equal((await (await fetch(base + "/api/pins?group=g1")).json())[0].text, "[Tin ghim] giá phòng");
  assert.ok([...app.store.analyzed].some((id) => id.startsWith("pin-p2")));
  app.store.markAnalyzed(app.store.messagesOf("g1").map((m) => m.id)); // chỉ kiểm tra phần tin mới bên dưới

  listener.emit("message", msg("1", "g1", "Đặt 1 phòng, 0901234567"));
  listener.emit("old_messages", [msg("1", "g1", "trùng"), msg("2", "g1", { title: "ảnh" })]);
  listener.emit("message", msg("3", "g2", "nhóm không theo dõi"));
  listener.emit("message", msg("4", "g1", "chat riêng", 0));
  assert.equal(app.store.messagesOf("g1").length, 6);
  assert.equal(app.store.messagesOf("g2").length, 0);

  await post("/api/analyze", {});
  await done();
  assert.match(app.job.message, /^Lỗi: Google Sheet/);
  assert.equal(app.store.records.length, 1);
  assert.equal(app.store.records[0].synced, false);
  assert.equal(app.store.records[0].tin_goc, "Lan: Đặt 1 phòng, 0901234567");

  failSheet = false;
  await post("/api/analyze", {});
  await done();
  assert.equal(prompts.length, 1, "tin đã phân tích không được gửi lại cho Claude");
  assert.equal(posted[0].rows.length, 1);
  assert.equal(posted[0].token, "bimat");
  assert.equal(app.store.records[0].synced, true);

  assert.match(toCsv(app.store.records, app.store.settings.columns), /"'=HACK\(\)"/);
  await post("/api/sync", { days: 7 });
  await done();
  assert.match(app.job.message, /nhận 1 tin.*1 tin mới/);
  const synced = app.store.messagesOf("g1").find((m) => m.id === "c7");
  assert.deepEqual([synced.sender, synced.text], ["Hoa", "[đính kèm] bảng giá"]);
  assert.equal(app.store.messagesOf("u5").length, 0);

  assert.deepEqual([...new Set(calls)].sort(), ["getAllGroups", "getCloudMessage", "getGroupInfo", "getGroupMembersInfo", "getListBoard", "getOwnId", "requestOldMessages", "syncMessages"]);
});

test("Claude lỗi thì tin vẫn còn để phân tích lại", async () => {
  const { createStore } = await import("../zalo_bridge/store.js");
  const { analyze } = await import("../zalo_bridge/analyze.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zalo-"));
  const store = createStore(dir);
  store.saveSettings({ groups: [{ id: "g1", name: "A" }] });
  store.addMessage({ id: "1", groupId: "g1", sender: "Lan", ts: 1, text: "x" });
  await assert.rejects(analyze(store, async () => { throw new Error("boom"); }));
  assert.equal(createStore(dir).analyzed.size, 0);
  assert.equal(createStore(dir).messagesOf("g1").length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("sheet ghim: chia phần, chạy tiếp được sau lỗi, không gọi lại phần đã xong", async () => {
  const { createProducts, chunkTabs, sheetIds } = await import("../zalo_bridge/products.js");
  const { zipSync, strToU8 } = await import("../zalo_bridge/node_modules/fflate/esm/index.mjs");
  const { readXlsx } = await import("../zalo_bridge/xlsx.js");
  const xlsx = Buffer.from(zipSync(Object.fromEntries(Object.entries({
    "xl/workbook.xml": '<workbook><sheets><sheet name="Giá &amp; tour" sheetId="1" r:id="r1"/><sheet name="ẩn" state="hidden" sheetId="2" r:id="r2"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Target="worksheets/sheet2.xml"/></Relationships>',
    "xl/sharedStrings.xml": "<sst><si><t>Đà Nẵng</t></si></sst>",
    "xl/worksheets/sheet1.xml": '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" s="1"/><c r="C1"><v>990</v></c></row><row r="2"/></sheetData></worksheet>',
    "xl/worksheets/sheet2.xml": "<worksheet/>",
  }).map(([k, v]) => [k, strToU8(v)]))));
  assert.deepEqual(readXlsx(xlsx), [{ name: "Giá & tour", rows: ["Đà Nẵng | 990"] }]);

  const parts = chunkTabs([{ name: "a", rows: Array.from({ length: 30 }, (_, i) => `dòng ${i} ${"x".repeat(50)}`) }], 500);
  assert.ok(parts.length > 2);
  assert.ok(parts.every((p) => p.includes("dòng 0 ")), "phần nào cũng có dòng tiêu đề");
  for (let i = 0; i < 30; i++) assert.ok(parts.join("").includes(`dòng ${i} `));

  const id = "A".repeat(30);
  assert.deepEqual(sheetIds([`xem https://docs.google.com/spreadsheets/d/${id}/edit?gid=1 và https://evil.example/d/x`, `https://docs.google.com/spreadsheets/d/${id}`]), [id]);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zalo-"));
  let fail = true, runs = 0;
  const options = {
    dir,
    fetchFn: async () => ({ ok: true, status: 200, headers: new Headers({ "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), arrayBuffer: async () => xlsx }),
    runner: async () => { runs++; if (fail) throw new Error("hết hạn mức"); return [{ tab: "Giá", ten: "Tour" }]; },
  };
  const first = createProducts(options);
  await first.run([id]);
  assert.match(first.state.message, /Chưa xong/);
  fail = false;
  await first.run([id]);
  assert.match(first.state.message, /Xong: 1\/1/);
  const again = createProducts(options);
  await again.run([id]);
  assert.equal(runs, 2);
  assert.equal(again.rows()[0].ten, "Tour");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("dữ liệu phòng: trích từ tin nhắn một lần, gộp dòng khách sạn của sheet ghim", async () => {
  const { createStore } = await import("../zalo_bridge/store.js");
  const { createRooms, fromProducts } = await import("../zalo_bridge/rooms.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zalo-"));
  const store = createStore(dir);
  store.saveSettings({ groups: [{ id: "g1", name: "Quỹ phòng" }] });
  store.addMessage({ id: "1", groupId: "g1", sender: "A", ts: Date.parse("2026-12-10"), text: "1/1 còn 10p Deluxe" });
  store.addMessage({ id: "2", groupId: "g1", sender: "A", ts: 2, text: "[đính kèm]" });
  let runs = 0;
  const rooms = createRooms({ dir, store, runner: async () => { runs++; return [{ msg_id: "1", khach_san: "Halora" }, { msg_id: "bịa", khach_san: "x" }]; } });
  await rooms.run();
  await rooms.run();
  assert.equal(runs, 1);
  assert.deepEqual(rooms.rows().map((r) => [r.khach_san, r.nguon, r.cap_nhat]), [["Halora", "Quỹ phòng", "2026-12-10"]]);
  assert.deepEqual(fromProducts([{ loai: "tour", ten: "t" }, { loai: "khách sạn", ten: "KS" }]).map((r) => r.khach_san), ["KS"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("so giá: code chọn bên rẻ hơn, chênh quá lớn thì gắn cần kiểm tra; Excel ghi rồi đọc lại được", async () => {
  const { decide } = await import("../zalo_bridge/compare.js");
  const { writeXlsx } = await import("../zalo_bridge/xlsxwrite.js");
  const { readXlsx } = await import("../zalo_bridge/xlsx.js");
  assert.equal(decide({ gia_a: 2000, gia_b: 1800, chac_chan: "chắc" }, "A", "B").chon, "B");
  assert.equal(decide({ gia_a: 1000, gia_b: 3000, chac_chan: "chắc" }, "A", "B").chac_chan, "cần kiểm tra");
  assert.equal(decide({ gia_a: 1000, gia_b: 0 }, "A", "B"), null);
  const out = readXlsx(writeXlsx([{ name: "So <sánh>", rows: [["Tên", "Giá"], ["=1+1 & Huế", 2000]] }]));
  assert.deepEqual(out, [{ name: "So <sánh>", rows: ["Tên | Giá", "=1+1 & Huế | 2000"] }]);
});

test("gộp khách sạn viết khác tên nhưng cùng tab", async () => {
  const { groupByTabs } = await import("../zalo_bridge/compare.js");
  const g = groupByTabs([{ khach_san: "Venus Giti", tab_id: "0" }, { khach_san: "Venusgiti", tab_id: "0" }, { khach_san: "Khác", tab_id: "1" }], [{ name: "a" }, { name: "b" }]);
  assert.deepEqual(g.map((x) => x.names), [["Venus Giti", "Venusgiti"], ["Khác"]]);
});

test("chỉ lấy từ hôm nay trở đi", async () => {
  const { isUpcoming } = await import("../zalo_bridge/dates.js");
  const today = "2026-12-18";
  for (const past of ["17/12/2026", "01/06 - 30/09/2026", "16/04/2025", "2025", "tháng 3/2026", "10.12.26", "2024-09-05"])
    assert.equal(isUpcoming(past, today), false, past);
  for (const keep of ["18/12/2026", "01/01/2027", "01/01 - 31/05/2026 và 01/10 - 31/12/2026", "30/12, 05/01", "", "hàng tuần", "tháng 12/2026"])
    assert.equal(isUpcoming(keep, today), true, keep);
});
