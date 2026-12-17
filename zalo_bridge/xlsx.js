// Đọc xlsx thành văn bản: mỗi tab là các dòng "ô | ô | ô". Chỉ đọc giá trị đã tính, bỏ tab ẩn.
import { unzipSync, strFromU8 } from "fflate";

const decode = (s) =>
  s.replace(/&(#x?[0-9a-fA-F]+|amp|lt|gt|quot|apos);/g, (_, e) => {
    if (e[0] !== "#") return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[e];
    return String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
  });
const texts = (xml) => [...xml.matchAll(/<t(?: [^>]*)?>([^<]*)<\/t>/g)].map((m) => decode(m[1])).join("");
const attr = (tag, name) => tag.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))?.[1];

export function readXlsx(buffer) {
  const zip = unzipSync(new Uint8Array(buffer), {
    filter: (f) => /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/.test(f.name),
  });
  const xml = (name) => (zip[name] ? strFromU8(zip[name]) : "");
  const shared = [...xml("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1]));
  const targets = Object.fromEntries(
    [...xml("xl/_rels/workbook.xml.rels").matchAll(/<Relationship [^>]*>/g)].map(([tag]) => [attr(tag, "Id"), attr(tag, "Target")])
  );

  return [...xml("xl/workbook.xml").matchAll(/<sheet [^>]*>/g)]
    .filter(([tag]) => !/hidden/i.test(attr(tag, "state") || ""))
    .map(([tag]) => {
      const target = targets[attr(tag, "r:id")].replace(/^\/?(xl\/)?/, "xl/");
      const rows = [];
      for (const row of xml(target).matchAll(/<row [^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
        const cells = [];
        for (const [, props, body] of (row[1] || "").matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
          if (!body) continue;
          const type = attr(props, "t");
          const raw = body.match(/<v>([^<]*)<\/v>/)?.[1];
          let value = "";
          if (type === "s") value = shared[Number(raw)] || "";
          else if (type === "inlineStr") value = texts(body);
          else if (raw !== undefined) value = decode(raw);
          value = value.replace(/\s+/g, " ").trim();
          if (value) cells.push(value);
        }
        if (cells.length) rows.push(cells.join(" | "));
      }
      return { name: decode(attr(tag, "name")), rows };
    });
}
