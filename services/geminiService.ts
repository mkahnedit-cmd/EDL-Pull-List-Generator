import { FrameRate, PullListEntry } from "../types";
import { applyHandle } from "../utils/timecodeHelper";

// Keep validation regex on client for immediate feedback
const TIMECODE_REGEX = /^\d{1,2}:\d{2}:\d{2}[:;]\d{2}$/;

const validateFileStructure = (content: string): void => {
  if (!content || content.trim().length === 0) {
    throw new Error("The uploaded file is empty.");
  }

  // Check for XML
  if (content.trim().startsWith('<') || content.includes('<?xml')) {
     return; // Valid XML candidate
  }

  const lines = content.split('\n');
  if (lines.length < 2) {
     // Might be a single line XML that wasn't caught or just too short
     if (content.includes('<xmeml') || content.includes('<sequence')) return;
     throw new Error("The file content is too short.");
  }

  // Check for CMX3600
  const hasEditLine = lines.some(line => /^\d{3,}\s+/.test(line.trim()));
  const hasCmxHeader = lines.some(line => /^(TITLE|FCM):/.test(line.trim()));
  if (hasEditLine || hasCmxHeader) return;

  // Check for CSV/Tabular/Columnar
  // Heuristic: Look for common headers or delimiter patterns with timecodes
  const commonHeaders = ['tape', 'reel', 'source', 'timecode', 'clip', 'name', 'in', 'out', 'tc', 'cam'];
  const hasColumnarHeader = lines.some(line => {
     const lower = line.toLowerCase();
     return commonHeaders.some(h => lower.includes(h)) && (line.includes('\t') || line.includes(','));
  });

  if (hasColumnarHeader) return;

  // Fallback: If it contains valid looking timecodes, we'll let the AI try to parse it
  const hasTimecode = lines.some(line => /\d{1,2}:\d{2}:\d{2}[:;]\d{2}/.test(line));
  if (hasTimecode) return;

  throw new Error("The file format is not recognized. Supported formats: CMX3600 EDL, FCP7/Premiere XML, CSV, or Tab-delimited lists.");
};

const validateTimecode = (tc: string, frameRate: FrameRate): void => {
  if (!TIMECODE_REGEX.test(tc)) {
    throw new Error(`Invalid timecode format: "${tc}". Expected HH:MM:SS:FF or HH:MM:SS;FF`);
  }

  const parts = tc.split(/[:;]/);
  const frames = parseInt(parts[3], 10);
  const maxFrames = frameRate === FrameRate.FPS_23_98 ? 24 : 30;
  
  if (frames >= maxFrames) {
    throw new Error(`Frame count ${frames} exceeds limit for ${frameRate}fps (max ${maxFrames - 1}). Timecode: ${tc}`);
  }
};

export const parseEDLWithGemini = async (
  edlContent: string,
  frameRate: FrameRate
): Promise<PullListEntry[]> => {
  
  // 1. Pre-validation (Client Side)
  try {
    validateFileStructure(edlContent);
  } catch (error: any) {
    throw new Error(`File Validation Error: ${error.message}`);
  }

  try {
    // 2. Call the Secure Serverless Function
    const response = await fetch('/api/generate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        edlContent,
        frameRate
      }),
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(errorData.error || `Server Error: ${response.status} ${response.statusText}`);
    }

    const parsed = await response.json();

    if (!parsed.entries || !Array.isArray(parsed.entries)) {
        throw new Error("Unexpected response format from server.");
    }

    if (parsed.entries.length === 0) {
        throw new Error("No valid edit events were found. Please verify the file content.");
    }

    // 3. Post-validation & Apply Handles (Client Side Business Logic)
    const processedEntries = parsed.entries.map((entry: PullListEntry, index: number) => {
      try {
        if (!entry.sourceIn) throw new Error("Missing Source IN");
        if (!entry.sourceOut) throw new Error("Missing Source OUT");
        
        // Validate format
        validateTimecode(entry.sourceIn, frameRate);
        validateTimecode(entry.sourceOut, frameRate);
        
        if (!entry.avType) throw new Error("Missing A/V Type");

        // Use passed tape name or default if missing (though schema requires it)
        const tapeName = entry.tapeName || "UNKNOWN_TAPE";

        // Apply 1 second handles
        return {
          ...entry,
          tapeName,
          sourceIn: applyHandle(entry.sourceIn, frameRate, -1),
          sourceOut: applyHandle(entry.sourceOut, frameRate, 1)
        };

      } catch (err: any) {
        throw new Error(`Row ${index + 1}: ${err.message}`);
      }
    });

    return processedEntries;

  } catch (error: any) {
    // Passthrough specific validation errors
    if (error.message.startsWith("Row") || error.message.startsWith("File Validation") || error.message.startsWith("No valid edit")) {
      throw error;
    }
    
    console.error("EDL Parsing Error:", error);
    throw new Error(error.message || "Failed to process file. Please try again.");
  }
};