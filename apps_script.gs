// Dán vào Google Sheet: Tiện ích mở rộng > Apps Script.
// Đổi TOKEN thành chuỗi bí mật của bạn (trùng với ô "Mã bí mật" trên giao diện).
// Triển khai > Tùy chọn triển khai mới > Ứng dụng web:
//   Thực thi với tư cách: Tôi | Người có quyền truy cập: Bất kỳ ai
const TOKEN = 'DOI_CHUOI_NAY';
const SHEET_NAME = 'Zalo';

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const data = JSON.parse(e.postData.contents);
    if (TOKEN === 'DOI_CHUOI_NAY' || data.token !== TOKEN) return reply({ ok: false, error: 'Sai mã bí mật' });

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const name = ['SanPham', 'Phong'].indexOf(data.sheet) >= 0 ? data.sheet : SHEET_NAME;
    const sheet = ss.getSheetByName(name) || ss.insertSheet(name);
    if (data.replace) sheet.clearContents();
    const headers = sheet.getLastRow()
      ? sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0]
      : [];
    data.headers.forEach(function (h) { if (headers.indexOf(h) < 0) headers.push(h); });
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sheet.setFrozenRows(1);

    // Bỏ qua record_id đã có (khi gửi lại sau lỗi mạng)
    const idCol = headers.indexOf('record_id');
    const seen = {};
    if (sheet.getLastRow() > 1) {
      sheet.getRange(2, idCol + 1, sheet.getLastRow() - 1, 1).getValues()
        .forEach(function (r) { seen[r[0]] = true; });
    }

    const idIn = data.headers.indexOf('record_id');
    const rows = data.rows
      .filter(function (r) { return !seen[r[idIn]]; })
      .map(function (r) {
        return headers.map(function (h) {
          const i = data.headers.indexOf(h);
          const v = i < 0 ? '' : r[i];
          return /^[=+\-@]/.test(v) ? "'" + v : v;
        });
      });
    if (rows.length) {
      const range = sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, headers.length);
      range.setNumberFormat('@').setValues(rows); // dạng văn bản để giữ số 0 đầu của SĐT
    }
    return reply({ ok: true, added: rows.length });
  } catch (err) {
    return reply({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function reply(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
