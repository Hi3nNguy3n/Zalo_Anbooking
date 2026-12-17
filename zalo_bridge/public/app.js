// Mọi nội dung từ Zalo đều gắn bằng textContent (không dùng innerHTML).
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const api = async (url, body) => {
  const res = await fetch(url, body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.status);
  return data;
};

let state, groups = null, loadingGroups = false, current = null, tab = "msgs", formFilled = false, lastCounts = "", loadedTab = "", loadedAt = 0;

async function refresh() {
  state = await api("/api/state");
  const { status, detail, qr } = state.zalo;
  const online = status === "online" || status === "reconnecting";
  // Đã có phiên thì vẫn cho xem tin đã lưu dù đang mất kết nối
  const inside = online || state.hasSession;
  $("status").textContent = { logged_out: "Chưa đăng nhập", connecting: "Đang kết nối…", qr: "Chờ quét QR", scanned: "Chờ xác nhận", online: "● Đang đọc", reconnecting: "Đang nối lại…", error: "Lỗi" }[status] + (online || status === "error" ? ` ${detail}` : "");
  $("login").hidden = inside;
  $("nav").hidden = $("sync").hidden = $("days").hidden = $("analyze").hidden = $("logout").hidden = !inside;
  $("reconnect").hidden = !(state.hasSession && status === "error");
  $("loginText").textContent = detail || "Đăng nhập Zalo bằng mã QR";
  $("qr").hidden = status !== "qr";
  if (qr) $("qr").src = `data:image/png;base64,${qr}`;
  $("loginBtn").disabled = ["connecting", "qr", "scanned"].includes(status);
  for (const name of ["msgs", "data", "compare", "rooms", "products", "config"]) $(name).hidden = !inside || tab !== name;
  $("job").textContent = state.job.message;
  $("analyze").disabled = state.job.running;
  $("sync").disabled = state.job.running || status !== "online";
  if (!formFilled) fillForm();
  if (online && !groups) await loadGroups();
  if (!online && !groups && state.settings.groups.length) renderGroups();
  // Mở sẵn nhóm đầu tiên đang theo dõi
  if (inside && !current && state.settings.groups.length) select(state.settings.groups[0]);
  const countKey = JSON.stringify(state.counts);
  if (countKey !== lastCounts) {
    lastCounts = countKey;
    renderGroups();
  }
  if (inside && tab === "msgs") await loadMessages();
  const loaders = { data: loadRecords, products: loadProducts, rooms: loadRooms, compare: loadCompare };
  if (inside && loaders[tab] && (tab !== loadedTab || Date.now() - loadedAt > 6000)) {
    loadedTab = tab;
    loadedAt = Date.now();
    await loaders[tab]();
  }
}

async function loadGroups() {
  if (loadingGroups) return;
  loadingGroups = true;
  try {
    groups = await api("/api/groups");
    renderGroups();
  } finally {
    loadingGroups = false;
  }
}

function renderGroups() {
  const watched = new Set(state.settings.groups.map((g) => g.id));
  const q = $("search").value.toLowerCase();
  const list = (groups || state.settings.groups)
    .filter((g) => g.name.toLowerCase().includes(q))
    .sort((a, b) => watched.has(b.id) - watched.has(a.id));
  $("groups").replaceChildren(...list.map((g) => {
    const box = el("input", { type: "checkbox", checked: watched.has(g.id), ariaLabel: `Theo dõi ${g.name}` });
    box.onclick = async (e) => {
      e.stopPropagation();
      const next = state.settings.groups.filter((x) => x.id !== g.id);
      if (box.checked) next.push({ id: g.id, name: g.name });
      state.settings = await api("/api/settings", { groups: next });
      select(g);
      if (box.checked) load();
    };
    const row = el("div", { className: `group${current?.id === g.id ? " on" : ""}` }, box, el("span", { textContent: watched.has(g.id) ? `${g.name} (${state.counts[g.id] ?? 0} tin)` : g.name }));
    row.onclick = () => select(g);
    return row;
  }));
}

function select(group) {
  current = group;
  $("groupName").textContent = group.name;
  $("messages").replaceChildren();
  $("loadInfo").textContent = "";
  $("pinBox").hidden = true;
  renderGroups();
  loadMessages();
}

let messageKey = "";
async function loadMessages() {
  if (!current) return;
  const id = current.id;
  $("load").hidden = !state.settings.groups.some((g) => g.id === id);
  const pins = await api(`/api/pins?group=${encodeURIComponent(id)}`);
  if (id !== current.id) return;
  $("pinBox").hidden = !pins.length;
  $("pinCount").textContent = `📌 ${pins.length} tin ghim / ghi chú`;
  $("pins").replaceChildren(...pins.map((p) => el("div", { className: "msg" },
    el("small", { textContent: `${p.sender} · ${new Date(p.ts).toLocaleString("vi-VN")}` }),
    el("div", { textContent: p.text }),
  )));
  const list = await api(`/api/messages?group=${encodeURIComponent(id)}`);
  if (id !== current.id) return;
  const box = $("messages");
  const key = id + list.map((m) => m.id + m.analyzed).join();
  if (key === messageKey && box.childElementCount) return;
  messageKey = key;
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40 || !box.childElementCount;
  box.replaceChildren(...(list.length ? list.map((m) => el("div", { className: "msg" },
    el("small", { textContent: `${m.sender} · ${new Date(m.ts).toLocaleString("vi-VN")}${m.analyzed ? " · ✓ đã phân tích" : ""}` }),
    el("div", { textContent: m.text }),
  )) : [el("p", { className: "muted", textContent: "Chưa có tin. Tick nhóm này để bắt đầu thu thập." })]));
  if (atBottom) box.scrollTop = box.scrollHeight;
}

async function load() {
  if (!current) return;
  const id = current.id;
  $("load").disabled = true;
  $("loadInfo").textContent = "Đang tải…";
  let info;
  try {
    const r = await api("/api/load", { group: id, pages: 4 });
    info = [`Thêm ${r.added} tin, ${r.pins} tin ghim.`, ...r.errors].join(" ");
    await loadMessages();
  } catch (e) {
    info = e.message;
  }
  $("load").disabled = false;
  if (current?.id === id) $("loadInfo").textContent = info;
}

// Bảng có ô tìm chung và bộ lọc theo từng cột. Cột ít giá trị thì chọn từ danh sách, còn lại gõ để lọc.
const PAGE = 500;
const tables = {};
const fold = (v) => String(v ?? "").normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();

function showTable(id, columns, rows) {
  const signature = JSON.stringify([columns, rows]);
  let t = tables[id];
  if (t?.signature === signature) return;
  const headKey = JSON.stringify(columns);
  if (!t || t.headKey !== headKey) t = tables[id] = buildTable(id, columns, headKey);
  Object.assign(t, { signature, rows });
  t.controls.forEach((control, i) => fillOptions(control, columns[i], rows));
  drawRows(t);
}

function buildTable(id, columns, headKey) {
  const t = { columns, headKey };
  const redraw = () => drawRows(t);
  t.search = el("input", { placeholder: "Tìm trong mọi cột (không cần dấu)…", ariaLabel: "Tìm trong bảng", oninput: redraw });
  t.count = el("span", { className: "muted" });
  const clear = el("button", { textContent: "Xóa lọc", onclick: () => {
    t.search.value = "";
    t.controls.forEach((c) => (c.firstChild.value = ""));
    redraw();
  } });
  // mỗi ô lọc là một span, bên trong là <select> hoặc <input>
  t.controls = columns.map(() => el("span"));
  t.body = el("tbody");
  t.redraw = redraw;
  $(id).replaceChildren(el("thead", {},
    el("tr", {}, ...columns.map(([, label]) => el("th", { textContent: label }))),
    el("tr", {}, ...t.controls.map((c) => el("th", {}, c))),
  ), t.body);
  const bar = $(`${id}Filter`);
  bar.replaceChildren(t.search, clear, t.count);
  return t;
}

function fillOptions(holder, [key, label, format], rows) {
  const t = Object.values(tables).find((x) => x.controls.includes(holder));
  const old = holder.firstChild;
  if (old && old === document.activeElement) return; // đang chọn/gõ thì không vẽ lại
  const values = [...new Set(rows.map((r) => String(format ? format(r[key]) : r[key] ?? "")))].filter(Boolean);
  const useSelect = values.length > 0 && values.length <= 60;
  const value = old?.value || "";
  let control;
  if (useSelect) {
    values.sort((a, b) => a.localeCompare(b, "vi", { numeric: true }));
    if (value && !values.includes(value)) values.unshift(value);
    control = el("select", { onchange: t.redraw }, el("option", { value: "", textContent: "Tất cả" }),
      ...values.map((v) => el("option", { value: v, textContent: v.length > 50 ? `${v.slice(0, 50)}…` : v })));
  } else {
    control = el("input", { placeholder: "lọc…", oninput: t.redraw });
  }
  control.ariaLabel = `Lọc ${label}`;
  control.value = value;
  holder.replaceChildren(control);
}

function drawRows(t) {
  const q = fold(t.search.value);
  const filters = t.controls.map((h) => ({ exact: h.firstChild?.tagName === "SELECT", value: h.firstChild?.value || "" }));
  const matched = t.rows.filter((row) => {
    const cells = t.columns.map(([key, , format]) => String(format ? format(row[key]) : row[key] ?? ""));
    return (!q || fold(cells.join(" ")).includes(q)) &&
      filters.every((f, i) => !f.value || (f.exact ? cells[i] === f.value : fold(cells[i]).includes(fold(f.value))));
  });
  t.count.textContent = `${matched.length}/${t.rows.length} dòng${matched.length > PAGE ? ` (hiện ${PAGE} dòng đầu, lọc thêm để thu hẹp)` : ""}`;
  t.body.replaceChildren(...matched.slice(0, PAGE).map((row) =>
    el("tr", {}, ...t.columns.map(([key, , format]) => el("td", { textContent: format ? format(row[key]) : row[key] ?? "" })))));
}

async function loadRecords() {
  const columns = [["nhom", "Nhóm"], ...state.settings.columns.map((c) => [c.key, c.key]), ["tin_goc", "Tin gốc"], ["synced", "Sheet", (v) => (v ? "✓" : "chưa")]];
  showTable("records", columns, await api("/api/records"));
}

async function loadProducts() {
  const p = await api("/api/products");
  $("runProducts").disabled = p.running;
  $("stopProducts").disabled = !p.running;
  $("productInfo").textContent = `${p.sheets.length} sheet ghim. ${p.message}`;
  const cols = ["tab", "loai", "ten", "diem_den", "thoi_luong", "khoi_hanh", "mua", "phuong_tien", "gia", "hoa_hong", "ghi_chu"];
  showTable("productRows", cols.map((c) => [c, c]), p.rows);
}

async function loadRooms() {
  const r = await api("/api/rooms");
  $("runRooms").disabled = r.running;
  $("roomInfo").textContent = r.message;
  showTable("roomRows", [["khach_san", "Khách sạn"], ["hang_phong", "Hạng phòng"], ["dia_diem", "Địa điểm"], ["ngay", "Ngày áp dụng"], ["mua", "Mùa"], ["so_luong", "Số phòng"], ["gia", "Giá"], ["ghi_chu", "Ghi chú"], ["nguon", "Nguồn"], ["cap_nhat", "Ngày đăng"]], r.rows);
}

async function loadCompare() {
  const r = await api("/api/compare");
  $("runCompare").disabled = r.running;
  $("compareInfo").textContent = r.message;
  const money = (v) => Number(v || 0).toLocaleString("vi-VN");
  showTable("compareRows", [["khach_san", "Khách sạn"], ["hang_phong", "Hạng phòng"], ["ngay", "Ngày"], ["mua", "Mùa"], ["gia_a", r.nameA || "Đối tác A", money], ["gia_b", r.nameB || "Đối tác B", money], ["chon", "Nên chọn"], ["chenh_lech", "Chênh lệch", money], ["chac_chan", "Độ tin cậy"], ["khac_biet", "Điều kiện khác nhau"]], r.rows);
}

function fillForm() {
  const s = state.settings;
  for (const k of ["instruction", "model", "autoMinutes", "sheetUrl"]) $(k).value = s[k];
  $("columns").value = s.columns.map((c) => `${c.key}: ${c.desc}`).join("\n");
  $("sheetToken").placeholder = s.hasSheetToken ? "đã lưu, để trống nếu không đổi" : "";
  formFilled = true;
}

$("save").onclick = async () => {
  const columns = $("columns").value.split("\n").filter((l) => l.trim()).map((l) => {
    const [key, ...rest] = l.split(":");
    return { key: key.trim(), desc: rest.join(":").trim() };
  });
  const body = { columns };
  for (const k of ["instruction", "model", "autoMinutes", "sheetUrl", "sheetToken"]) body[k] = $(k).value.trim();
  try {
    state.settings = await api("/api/settings", body);
    $("sheetToken").value = "";
    fillForm();
    $("saved").textContent = "Đã lưu";
  } catch (e) {
    $("saved").textContent = e.message;
  }
};
const post = (url) => api(url, {}).then(() => { loadedAt = 0; return refresh(); });
$("loginBtn").onclick = () => post("/api/login");
$("sync").onclick = () => api("/api/sync", { days: $("days").value }).then(refresh);
$("runProducts").onclick = () => post("/api/products");
$("stopProducts").onclick = () => post("/api/products/stop");
$("runRooms").onclick = () => post("/api/rooms");
$("runCompare").onclick = () => post("/api/compare");
$("analyze").onclick = () => post("/api/analyze");
$("reconnect").onclick = () => post("/api/reconnect");
$("logout").onclick = () => { groups = null; current = null; post("/api/logout"); };
$("reload").onclick = () => { groups = null; refresh(); };
$("search").oninput = renderGroups;
$("load").onclick = load;
for (const b of document.querySelectorAll("nav button")) b.onclick = () => {
  tab = b.dataset.tab;
  document.querySelectorAll("nav button").forEach((x) => x.classList.toggle("on", x === b));
  refresh();
};

(async function loop() {
  try {
    await refresh();
  } catch (e) {
    $("status").textContent = e.message;
  }
  setTimeout(loop, 2000);
})();
