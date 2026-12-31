import type { Cell } from "exceljs";

const columns = {
  service: "申请服务编号", name: "教授姓名", school: "学校", faculty: "所属研究科", email: "教授邮箱",
  major: "所属专攻", title: "教授职称", labName: "研究室名称", lab: "研究室官网", reference: "教授介绍链接",
  keywords: "研究方向关键词", field: "研究领域", intro: "研究内容简介",
};
export const professorHeaders = Object.values(columns);
const keys = Object.keys(columns) as (keyof typeof columns)[];
export const professorFields = keys.filter(k => k !== "service");
export const maxProfessors = 300;

export function workbookPrompt(service: string) {
  return [
    "请将本次查到的多位教授整理成一份可下载的 Excel 工作簿「待发教授.xlsx」，供 S-Profile 自动导入。只交付 .xlsx，不要输出代码、JSON 或其他格式。无需登录系统，不发送邮件。",
    "只建一张工作表，命名为「待发教授」。第 1 行按下列顺序设置 13 个独立列名（竖线仅为分隔符），不要增加标题、序号或其他列。",
    professorHeaders.join(" | "),
    "从第 2 行起每位教授一行，每行第一列必须原样填写申请服务编号 " + service + " 。不要写入学生姓名或其他学生资料。",
    "只使用大学或研究室公开资料。教授姓名、学校、所属研究科、教授个人邮箱必填。研究室官网和教授介绍链接至少填一项，使用完整的 http 或 https 网址。不得推测邮箱或使用公共邮箱。",
    "选填信息尽量补齐，未知留空。研究方向关键词用顿号分隔，含标点最多 100 个字符，完整说明放入研究内容简介。研究内容简介最多 1200 字，其余单元格最多 400 字。使用纯文本，不用公式、合并单元格、隐藏行列、宏或额外说明行。",
    "按学校、姓名和邮箱去重。不要收录身份冲突或缺少必填资料的记录，另在回复中说明。交付前回读检查列名、编号和人数。每份最多 300 位，文件不超过 2 MB。"
  ].join("\n");
}

function text(cell: Cell, key: keyof typeof columns) {
  const v = cell.value;
  if (cell.isMerged || cell.formula) throw Error(cell.address + " 请使用纯文本，不能用合并单元格或公式");
  if (v == null) return "";
  if (typeof v === "string") return v.trim();
  if (typeof v === "object" && "hyperlink" in v) {
    if (key === "lab" || key === "reference") return v.hyperlink.trim();
    if (key === "email" && /^mailto:/i.test(v.hyperlink)) {
      const label: unknown = v.text;
      if (typeof label === "string") return label.trim();
      if (label && typeof label === "object" && "richText" in label && Array.isArray(label.richText))
        return label.richText.map(part => part.text).join("").trim();
    }
  }
  if (typeof v === "object" && "richText" in v) return cell.text.trim();
  throw Error(cell.address + " 请填写纯文本");
}

function blank(cell: Cell) {
  const value = cell.value;
  if (value == null || typeof value === "string") return !value?.trim();
  return typeof value === "object" && "richText" in value && !cell.text.trim();
}

export function workbookError(message: string, rowNumbers: number[]) {
  return message.replace(/^第 (\d+) 条/, (prefix, i) => {
    const n = rowNumbers[Number(i)-1];
    return n ? "Excel 第 " + n + " 行" : prefix;
  });
}

export async function parseProfessorWorkbook(file: File, service: string) {
  if (!/\.xlsx$/i.test(file.name)) throw Error("仅支持 .xlsx 格式的 Excel 工作簿");
  if (!file.size || file.size > 2 * 1024 * 1024) throw Error("请使用非空且不超过 2 MB 的工作簿");
  const { default: ExcelJS } = await import("exceljs/dist/exceljs.min.js");
  const book = new ExcelJS.Workbook();
  try {
    await book.xlsx.load(await file.arrayBuffer(), {ignoreNodes:["dataValidations"]});
  } catch {
    throw Error("无法读取工作簿，请使用未加密的 .xlsx 文件");
  }
  const [sheet] = book.worksheets;
  if (book.worksheets.length !== 1 || sheet.state !== "visible")
    throw Error("请只保留一张名为「待发教授」的可见工作表");
  if (sheet.name !== "待发教授" && sheet.getCell("A1").text !== columns.service)
    throw Error("请复制当前服务的 Codex 制表指令重新制表。工作表应命名为「待发教授」，第 1 列应为「申请服务编号」，共 13 列");
  if (sheet.name !== "待发教授") throw Error("请将工作表命名为「待发教授」");
  if (sheet.getRow(1).hidden) throw Error("第 1 行表头已隐藏，请取消隐藏");
  keys.forEach((key, i) => {
    if (sheet.getColumn(i+1).hidden || text(sheet.getCell(1,i+1),key) !== columns[key])
      throw Error("第 " + (i+1) + " 列应为「" + columns[key] + "」，请按指令检查表头和列顺序");
  });
  // Iterate populated cells only. Excel can retain formatting far beyond the list.
  const rowNumbers: number[] = [];
  let count = 0;
  sheet.eachRow((row, n) => {
    let populated = false;
    row.eachCell((cell, i) => {
      if (blank(cell)) return;
      if (i > keys.length) throw Error(cell.address + " 超出模板的 13 列，请移除多余内容");
      populated = true;
    });
    if (n === 1 || !populated) return;
    count++;
    if (count <= maxProfessors + 1) rowNumbers.push(n);
  });
  if (!count) throw Error("表头下没有教授资料，请从第 2 行起填写，每位教授一行");
  if (count > maxProfessors)
    throw Error("共 " + count + " 条非空记录，第 " + rowNumbers[maxProfessors] + " 行起超出每份 " + maxProfessors + " 位的上限，请拆分文件");
  const rows: Record<string,string>[] = [];
  for (const n of rowNumbers) {
    const line = sheet.getRow(n);
    if (line.hidden) throw Error("第 " + n + " 行已隐藏，请先核对并取消隐藏");
    const values = Object.fromEntries(keys.map((key,i) => [key, text(line.getCell(i+1),key)]));
    if (Array.from(values.keywords).length > 100)
      throw Error("第 " + n + " 行研究方向关键词超过 100 个字符，请将长段落移至研究内容简介");
    const missing = keys.slice(0,5).filter(k => !values[k]).map(k => columns[k]);
    if (!values.lab && !values.reference) missing.push("研究室官网或教授介绍链接");
    if (missing.length) throw Error("第 " + n + " 行缺少" + missing.join("、"));
    if (values.service !== service)
      throw Error("第 " + n + " 行申请服务编号与当前学生服务不符，请检查文件或重新复制指令");
    rows.push(Object.fromEntries(professorFields.map(k=>[k,values[k]])));
  }
  return { workbookService: service, rows, rowNumbers };
}
