// Lọc bỏ giá/phòng đã qua ngày. Chuỗi ngày có nhiều dạng nên chỉ bỏ khi chắc chắn mọi mốc đều ở quá khứ.
export const todayVN = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Ho_Chi_Minh" });

const iso = (y, m, d) => `${y < 100 ? 2000 + y : y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

/** Ngày muộn nhất nhắc tới trong chuỗi, hoặc "" nếu không xác định được. */
export function lastDate(text) {
  const s = String(text || "");
  const found = [];
  let rest = s.replace(/(\d{4})-(\d{2})-(\d{2})/g, (_, y, m, d) => (found.push(iso(+y, m, d)), " "));
  rest = rest.replace(/(\d{1,2})[/.](\d{1,2})[/.](\d{4}|\d{2})(?!\d)/g, (_, d, m, y) => (+m <= 12 && found.push(iso(+y, m, d)), " "));
  rest = rest.replace(/(\d{1,2})\/(20\d{2})/g, (_, m, y) => (+m <= 12 && found.push(iso(+y, m, 31)), " "));
  // còn ngày chưa ghi năm (vd "30/12, 05/01") thì không đủ căn cứ để coi là đã qua
  if (/\d{1,2}\/\d{1,2}/.test(rest) && !found.length) return "";
  if (!found.length) {
    const years = [...rest.matchAll(/\b(20\d{2})\b/g)].map((m) => +m[1]);
    return years.length ? `${Math.max(...years)}-12-31` : "";
  }
  return found.sort().at(-1);
}

export const isUpcoming = (text, today = todayVN()) => {
  const last = lastDate(text);
  return !last || last >= today;
};
