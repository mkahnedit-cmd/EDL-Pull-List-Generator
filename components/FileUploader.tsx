import React, { useRef } from 'react';
import { Upload, FileText } from 'lucide-react';

interface FileUploaderProps {
  onFileLoaded: (content: string, fileName: string) => void;
  fileName: string | null;
}

export const FileUploader: React.FC<FileUploaderProps> = ({ onFileLoaded, fileName }) => {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      readFile(file);
    }
  };

  const readFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event.target?.result as string;
      onFileLoaded(content, file.name);
    };
    reader.readAsText(file);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const file = e.dataTransfer.files?.[0];
    if (file) {
      readFile(file);
    }
  };

  return (
    <div
      className="border-2 border-dashed border-slate-600 bg-slate-800/50 rounded-lg p-8 text-center hover:bg-slate-800 transition-colors cursor-pointer group"
      onClick={() => fileInputRef.current?.click()}
      onDragOver={(e) => e.preventDefault()}
      onDrop={handleDrop}
    >
      <input
        type="file"
        accept=".edl,.txt,.xml,.csv,.tsv"
        ref={fileInputRef}
        className="hidden"
        onChange={handleFileChange}
      />
      
      <div className="flex flex-col items-center justify-center gap-4">
        {fileName ? (
          <>
            <div className="w-16 h-16 bg-blue-500/20 rounded-full flex items-center justify-center text-blue-400">
              <FileText size={32} />
            </div>
            <div>
              <p className="text-lg font-medium text-slate-200">{fileName}</p>
              <p className="text-sm text-slate-400">Click to replace file</p>
            </div>
          </>
        ) : (
          <>
            <div className="w-16 h-16 bg-slate-700 rounded-full flex items-center justify-center text-slate-400 group-hover:text-blue-400 group-hover:bg-blue-500/10 transition-colors">
              <Upload size={32} />
            </div>
            <div>
              <p className="text-lg font-medium text-slate-200">Upload List File</p>
              <p className="text-sm text-slate-400 mt-1">Drag and drop or click to select</p>
              <p className="text-xs text-slate-500 mt-2">Supports .edl, .xml, .csv, .tsv, .txt</p>
            </div>
          </>
        )}
      </div>
    </div>
  );
};