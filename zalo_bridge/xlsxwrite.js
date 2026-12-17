// Ghi file xlsx tối giản: mỗi tab là {name, rows: [[ô,...]]}, hàng đầu là tiêu đề.
import { zipSync, strToU8 } from "fflate";

const esc = (s) =>
  String(s).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const col = (i) => (i >= 26 ? col(Math.floor(i / 26) - 1) : "") + String.fromCharCode(65 + (i % 26));

export function writeXlsx(tabs) {
  const NS = "http://schemas.openxmlformats.org";
  const xml = (s) => strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${s}`);
  const files = {
    "[Content_Types].xml": xml(`<Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${tabs.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`),
    "_rels/.rels": xml(`<Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    "xl/workbook.xml": xml(`<workbook xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships"><sheets>${tabs.map((t, i) => `<sheet name="${esc(t.name.slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": xml(`<Relationships xmlns="${NS}/package/2006/relationships">${tabs.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${NS}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${tabs.length + 1}" Type="${NS}/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`),
    "xl/styles.xml": xml(`<styleSheet xmlns="${NS}/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf/><xf fontId="1" applyFont="1"/><xf numFmtId="3" applyNumberFormat="1"/></cellXfs></styleSheet>`),
  };
  tabs.forEach((t, n) => {
    const rows = t.rows.map((r, i) =>
      `<row r="${i + 1}">${r.map((v, j) => {
        const ref = `${col(j)}${i + 1}`;
        if (typeof v === "number" && Number.isFinite(v)) return `<c r="${ref}" s="2"><v>${v}</v></c>`;
        // chuỗi nội tuyến: Excel không bao giờ coi là công thức
        return `<c r="${ref}" t="inlineStr"${i ? "" : ' s="1"'}><is><t xml:space="preserve">${esc(v ?? "")}</t></is></c>`;
      }).join("")}</row>`
    );
    const widths = (t.rows[0] || []).map((_, j) => `<col min="${j + 1}" max="${j + 1}" width="${Math.min(50, Math.max(12, ...t.rows.slice(0, 200).map((r) => String(r[j] ?? "").length + 2)))}" customWidth="1"/>`).join("");
    files[`xl/worksheets/sheet${n + 1}.xml`] = xml(`<worksheet xmlns="${NS}/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" state="frozen"/></sheetView></sheetViews>${widths && `<cols>${widths}</cols>`}<sheetData>${rows.join("")}</sheetData>${t.rows[0]?.length ? `<autoFilter ref="A1:${col(t.rows[0].length - 1)}${t.rows.length}"/>` : ""}</worksheet>`);
  });
  return Buffer.from(zipSync(files));
}
