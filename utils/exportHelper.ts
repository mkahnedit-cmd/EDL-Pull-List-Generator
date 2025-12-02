import { PullListEntry } from '../types';
import { utils, writeFile } from 'xlsx';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';

export const generateExcel = (groupedData: Record<string, PullListEntry[]>, filename: string) => {
  const wb = utils.book_new();
  const ws_data: (string | number)[][] = [];

  const sortedKeys = Object.keys(groupedData).sort();

  // Generator items to strictly exclude from the Excel export
  const EXCLUDED_GENERATORS = new Set([
      'slug', 
      'black', 
      'text', 
      'generic', 
      'bars and tone', 
      'color matte'
  ]);

  sortedKeys.forEach(fileName => {
    // Skip this list if it matches an excluded generator name
    if (EXCLUDED_GENERATORS.has(fileName.toLowerCase())) {
        return;
    }

    // 1. Section Header (File Name)
    ws_data.push([`File Name: ${fileName}`]);
    
    // 2. Column Headers
    ws_data.push(['Source IN', 'Source OUT', 'Type']);

    // 3. Data Rows
    groupedData[fileName].forEach(entry => {
      ws_data.push([
        entry.sourceIn,
        entry.sourceOut,
        entry.avType
      ]);
    });

    // 4. Empty row to separate lists visually
    ws_data.push([]); 
  });

  const ws = utils.aoa_to_sheet(ws_data);

  // Set column widths for better readability
  const wscols = [
    { wch: 25 }, // Source IN / File Name
    { wch: 25 }, // Source OUT
    { wch: 10 }, // Type
  ];
  ws['!cols'] = wscols;

  utils.book_append_sheet(wb, ws, "Pull List");
  writeFile(wb, filename);
};

export const generatePDF = (groupedData: Record<string, PullListEntry[]>, filename: string) => {
  const doc = new jsPDF();
  
  // Document Title
  doc.setFontSize(18);
  doc.text("Pull List", 14, 15);
  
  doc.setFontSize(10);
  doc.setTextColor(100);
  doc.text(`Generated: ${new Date().toLocaleString()}`, 14, 22);
  doc.setTextColor(0);

  let finalY = 25;
  const sortedKeys = Object.keys(groupedData).sort();

  sortedKeys.forEach(fileName => {
    // Check for page break room (approx header + 1 row height)
    const pageHeight = doc.internal.pageSize.height;
    if (finalY > pageHeight - 30) {
      doc.addPage();
      finalY = 20;
    }

    // Section Header
    doc.setFontSize(12);
    doc.setFont("helvetica", "bold");
    doc.text(`File Name: ${fileName}`, 14, finalY);
    
    // Prepare Table Data
    const tableBody = groupedData[fileName].map((entry, index) => [
       index + 1,
       entry.sourceIn,
       entry.sourceOut,
       entry.avType
    ]);

    // Draw Table
    autoTable(doc, {
      startY: finalY + 5,
      head: [['#', 'Source IN', 'Source OUT', 'Type']],
      body: tableBody,
      theme: 'striped',
      headStyles: { fillColor: [30, 41, 59] }, // Slate 900ish matches app theme
      styles: { fontSize: 10 },
      margin: { left: 14 },
      // Ensure we capture the end position of the table
      didDrawPage: (data) => {
         // could add footer here
      }
    });

    // Update finalY for the next loop
    // @ts-ignore - lastAutoTable is added by the plugin
    finalY = doc.lastAutoTable.finalY + 15;
  });

  doc.save(filename);
};