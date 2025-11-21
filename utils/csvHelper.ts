import { PullListEntry } from '../types';

export const generateCSV = (data: PullListEntry[]): string => {
  // Add headers - Removed Tape Name to align with simplified view, 
  // but kept File Name as a column so the CSV rows are identifiable.
  const headers = ['Source TC In', 'Source TC Out', 'A/V', 'File Name'];
  
  const rows = data.map(entry => [
    `"${entry.sourceIn}"`, // Quote to prevent excel auto-formatting messing up TCs
    `"${entry.sourceOut}"`,
    `"${entry.avType}"`,
    `"${entry.description.replace(/"/g, '""')}"` // Escape quotes
  ]);

  const csvContent = [
    headers.join(','),
    ...rows.map(row => row.join(','))
  ].join('\n');

  return csvContent;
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