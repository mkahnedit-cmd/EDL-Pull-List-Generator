import { PullListEntry } from '../types';

export const generateCSV = (groupedData: Record<string, PullListEntry[]>): string => {
  const sortedKeys = Object.keys(groupedData).sort();
  const chunks: string[] = [];

  // Headers for the columns within each list (tape/file name removed from rows)
  const tableHeaders = ['Source TC In', 'Source TC Out', 'Type'];

  sortedKeys.forEach(fileName => {
    // 1. Section Header (File Name)
    chunks.push(`File Name: ${fileName}`);
    
    // 2. Column Headers
    chunks.push(tableHeaders.join(','));

    // 3. Data Rows
    const entries = groupedData[fileName];
    entries.forEach(entry => {
      chunks.push([
        `"${entry.sourceIn}"`, // Quote to protect timecode format
        `"${entry.sourceOut}"`,
        `"${entry.avType}"`
      ].join(','));
    });

    // 4. Empty row to separate lists visually
    chunks.push(''); 
  });

  return chunks.join('\n');
};

export const downloadCSV = (content: string, filename: string) => {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', filename);
  link.style.visibility = 'hidden';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
};