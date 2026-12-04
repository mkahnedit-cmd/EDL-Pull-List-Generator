import type { PullListEntry } from '../types';

type Groups = [string, PullListEntry[]][];
const columns = ['Source In', 'Source Out', 'Type'];

function exportRows(entries: PullListEntry[]) {
  return entries.map(entry => [entry.sourceIn, entry.sourceOut, entry.avType]);
}

export async function generateExcel(groups: Groups): Promise<Blob> {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Pull List');
  [24, 24, 14].forEach((width, index) => { sheet.getColumn(index + 1).width = width; });
  for (const [name, entries] of groups) {
    if (sheet.rowCount) sheet.addRow([]).height = 8;
    const title = sheet.addRow([name]);
    sheet.mergeCells(title.number, 1, title.number, columns.length);
    const label = title.getCell(1);
    label.font = { bold: true, size: 13, color: { argb: 'FF14453E' } };
    label.alignment = { vertical: 'middle', wrapText: true };
    title.height = 24 * Math.max(1, Math.ceil(name.length / 48));
    const header = sheet.addRow(columns);
    header.height = 26;
    header.eachCell(cell => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF14453E' } };
      cell.alignment = { vertical: 'middle', indent: 1 };
    });
    for (const row of exportRows(entries)) {
      const line = sheet.addRow(row);
      line.height = 20;
      line.eachCell((cell, column) => {
        if (line.number % 2 === 0) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F6F4' } };
        if (column <= 2) cell.font = { name: 'Calibri', size: 11, color: { argb: 'FF14594E' } };
        cell.alignment = { vertical: 'middle', indent: 1 };
      });
    }
  }
  const bytes = new Uint8Array(await workbook.xlsx.writeBuffer());
  return new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

export async function generatePDF(groups: Groups): Promise<Blob> {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const doc = new jsPDF({ orientation: 'landscape' });
  for (const [index, [name, entries]] of groups.entries()) {
    if (index) doc.addPage();
    autoTable(doc, {
      head: [[{ content: name, colSpan: columns.length }], columns],
      body: exportRows(entries),
      theme: 'striped',
      headStyles: { fillColor: [20, 69, 62] },
      alternateRowStyles: { fillColor: [241, 246, 244] },
      margin: { top: 22, bottom: 17 },
      styles: { fontSize: 9, overflow: 'linebreak' },
      didDrawPage: () => {
        doc.setFillColor(7, 134, 110);
        doc.rect(14, 9, 1.4, 6, 'F');
        doc.setTextColor(20, 69, 62);
        doc.setFontSize(16);
        doc.text('Pull List', 18, 14);
        doc.setFontSize(9);
        doc.text(`Page ${doc.getNumberOfPages()}`, 14, doc.internal.pageSize.getHeight() - 9);
      },
    });
  }
  return doc.output('blob');
}
