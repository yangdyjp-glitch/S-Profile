import ExcelJS from "exceljs";
import { openTable } from "./professor-sheet.mjs";

// Build a clean template in the application. Never clone a student's file or
// serialize a student record, mailbox credentials, or CRM notes into Excel.
const ink = "17384A",
  teal = "12675E",
  muted = "506672";
const color = (hex) => ({ argb: "FF" + hex });
const fill = (hex) => ({ type: "pattern", pattern: "solid", fgColor: color(hex) });
function style(cell, bg, fg, bold = false, size = 11) {
  cell.fill = fill(bg);
  cell.font = { name: "Microsoft YaHei", size, bold, color: color(fg) };
  cell.alignment = { vertical: "middle", horizontal: "left", indent: 1, wrapText: true };
}
function sheet(book, name, title, widths, frozen = 2) {
  const s = book.addWorksheet(name, {
    properties: { defaultRowHeight: 25, tabColor: color(frozen ? teal : ink) },
    views: [{ state: frozen ? "frozen" : "normal", ySplit: frozen, showGridLines: false }],
    pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  s.columns = widths.map((width) => ({ width }));
  s.mergeCells(1, 1, 1, widths.length);
  s.getCell("A1").value = title;
  style(s.getCell("A1"), ink, "FFFFFF", true, 15);
  s.getRow(1).height = 39;
  return s;
}
function table(book, name, title, widths, headings) {
  const s = sheet(book, name, title, widths);
  s.getRow(2).height = 33;
  headings.forEach((v, j) => {
    const c = s.getCell(2, j + 1);
    c.value = v;
    style(c, teal, "FFFFFF", true);
    for (let i = 3; i <= 42; i++) {
      const target = s.getCell(i, j + 1);
      style(target, i % 2 ? "EFF5F7" : "FAFCFD", ink);
      target.numFmt = "@";
    }
  });
  s.pageSetup.printTitlesRow = "1:2";
  return s;
}
function template() {
  const book = new ExcelJS.Workbook();
  book.creator = "TYAI";
  const s = sheet(book, "学生信息", "进学部工作进程表", [20, 38, 20, 38], 0);
  s.getRow(2).height = 10;
  for (const [i, fields] of [
    ["档案编号", "学生姓名"],
    ["申请批次", "申请项目"],
    ["申请专业", "签约机构"],
    ["负责教务", "负责学管"],
    ["签约月份", "所在地"],
  ].entries()) {
    s.getRow(3 + i).height = 37;
    fields.forEach((name, j) => {
      const label = s.getCell(3 + i, j * 2 + 1);
      label.value = name;
      style(label, "DEEEEB", teal, true);
      const input = s.getCell(3 + i, j * 2 + 2);
      style(input, "F1F6FA", ink);
      input.numFmt = "@";
    });
  }
  s.mergeCells("A9:D9");
  s.getCell("A9").value = "请在“申请学校出愿情况”登记申请安排，在“邮件发送情况”查看教授联络记录。";
  style(s.getCell("A9"), "F5F6F4", muted);
  s.getRow(9).height = 32;
  table(
    book,
    "申请学校出愿情况",
    "申请学校的出愿情况",
    [24, 27, 27, 47, 39],
    ["合同校", "研究科", "出愿截止日期", "出愿要项链接", "备注"],
  );
  table(
    book,
    "邮件发送情况",
    "邮件发送情况一览",
    [18, 23, 31, 22, 39, 63, 25],
    ["退休情况", "学校", "所属学院", "教授姓名", "研究室官网", "教授回信", "备注"],
  );
  table(book, "邮箱", "学生邮箱", [37, 38, 38], ["邮箱账号", "使用说明", "备注"]);
  book.getWorksheet("邮箱").getCell("B3").value = "请在 TYAI 绑定邮箱，勿在此表保存密码或授权码。";
  book.getWorksheet("邮箱").getRow(3).height = 46;
  return book;
}
export async function archiveBook(data) {
  const book = template();
  const s = book.getWorksheet("学生信息");
  const inputs = [
    data.number,
    data.name,
    data.term,
    data.project,
    data.major,
    data.channel,
    data.teacher,
    data.manager,
    data.month,
    data.location,
  ];
  inputs.forEach((value, i) => {
    const text = String(value ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
    const row = 3 + Math.floor(i / 2);
    s.getCell(row, i % 2 ? 4 : 2).value = text;
    s.getRow(row).height = Math.max(s.getRow(row).height, Math.min(395, 20 * Math.ceil(text.length / 15)));
  });
  const bytes = Buffer.from(await book.xlsx.writeBuffer());
  await openTable(bytes);
  return bytes;
}
