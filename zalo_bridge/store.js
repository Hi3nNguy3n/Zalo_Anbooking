// Lưu trữ cục bộ trong thư mục data/ (không commit). Quyền file 0600 vì chứa nội dung chat.
import fs from "fs";
import path from "path";

export const DEFAULT_SETTINGS = {
  groups: [], // [{id, name}] các nhóm được theo dõi
  instruction:
    "Đây là tin nhắn trong các nhóm Zalo về đặt phòng/đặt dịch vụ (booking). " +
    "Trích ra mỗi yêu cầu đặt, hỏi chỗ, báo giá, thay đổi hoặc hủy thành một dòng. " +
    "Bỏ qua chào hỏi và chuyện phiếm.",
  columns: [
    { key: "loai", desc: "đặt mới / hỏi chỗ / báo giá / thay đổi / hủy" },
    { key: "khach", desc: "tên khách" },
    { key: "sdt", desc: "số điện thoại, giữ nguyên số 0 đầu" },
    { key: "dich_vu", desc: "phòng, tour, dịch vụ được nhắc tới" },
    { key: "ngay_bat_dau", desc: "ngày nhận/đi, dạng YYYY-MM-DD" },
    { key: "ngay_ket_thuc", desc: "ngày trả/về, dạng YYYY-MM-DD" },
    { key: "so_luong", desc: "số phòng, số khách" },
    { key: "gia", desc: "giá hoặc tiền cọc" },
    { key: "tom_tat", desc: "tóm tắt một câu" },
  ],
  model: "sonnet",
  autoMinutes: 0,
  sheetUrl: "",
  sheetToken: "",
};

export function createStore(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = (name) => path.join(dir, name);

  const readJson = (name, fallback) => {
    if (!fs.existsSync(file(name))) return fallback;
    return JSON.parse(fs.readFileSync(file(name), "utf-8"));
  };
  const writeJson = (name, value) => {
    fs.writeFileSync(file(name) + ".tmp", JSON.stringify(value, null, 2), { mode: 0o600 });
    fs.renameSync(file(name) + ".tmp", file(name));
  };

  const messages = new Map();
  if (fs.existsSync(file("messages.jsonl"))) {
    for (const line of fs.readFileSync(file("messages.jsonl"), "utf-8").split("\n")) {
      if (!line) continue;
      try {
        const m = JSON.parse(line);
        messages.set(m.id, m);
      } catch {
        // dòng ghi dở khi tắt máy đột ngột
      }
    }
  }
  const analyzed = new Set(readJson("analyzed.json", []));
  const records = readJson("records.json", []);
  const pins = readJson("pins.json", {});
  const settings = { ...DEFAULT_SETTINGS, ...readJson("settings.json", {}) };

  return {
    settings,
    records,
    analyzed,
    pins,
    savePins(groupId, list) {
      pins[groupId] = list;
      writeJson("pins.json", pins);
    },
    hasMessage: (id) => messages.has(id),
    saveSettings(patch) {
      Object.assign(settings, patch);
      writeJson("settings.json", settings);
    },
    addMessage(m) {
      const old = messages.get(m.id);
      // Tin đính kèm trước đây chưa đọc được nội dung thì cho phép ghi đè
      if (!m.id || (old && !(old.text === "[đính kèm]" && m.text !== old.text))) return false;
      messages.set(m.id, m);
      fs.appendFileSync(file("messages.jsonl"), JSON.stringify(m) + "\n", { mode: 0o600 });
      return true;
    },
    messagesOf(groupId) {
      return [...messages.values()].filter((m) => m.groupId === groupId).sort((a, b) => a.ts - b.ts);
    },
    markAnalyzed(ids) {
      ids.forEach((id) => analyzed.add(id));
      writeJson("analyzed.json", [...analyzed]);
    },
    saveRecords() {
      writeJson("records.json", records);
    },
  };
}
