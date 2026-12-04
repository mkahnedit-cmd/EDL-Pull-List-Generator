import { useRef } from 'react';
import { FileUp } from 'lucide-react';

interface FileUploaderProps {
  onSelect: (file: File) => void;
  fileName?: string;
}

export function FileUploader({ onSelect, fileName }: FileUploaderProps) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div onDragOver={event => event.preventDefault()} onDrop={event => {
      event.preventDefault();
      const file = event.dataTransfer.files[0];
      if (file) onSelect(file);
    }}>
      <input ref={input} type="file" accept=".xml,.edl" hidden onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (file) onSelect(file);
      }} />
      <button type="button" className="dropzone" onClick={() => input.current?.click()}>
        <span className="upload-icon"><FileUp size={21} aria-hidden="true" /></span>
        <strong>{fileName || 'Choose a file'}</strong>
        <span>{fileName ? 'Click or drop to replace' : 'or drag and drop an XML or EDL'}</span>
      </button>
    </div>
  );
}
