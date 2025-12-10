import { FrameRate, PullListEntry } from "../types";
import { applyHandle, timecodeToFrames, framesToTimecode, isDropFrame } from "../utils/timecodeHelper";

// Keep validation regex on client for immediate feedback
const TIMECODE_REGEX = /^\d{1,2}:\d{2}:\d{2}[:;]\d{2}$/;

const validateFileStructure = (content: string): void => {
  if (!content || content.trim().length === 0) {
    throw new Error("The uploaded file is empty.");
  }

  const trimmed = content.trim();

  // Strict XML check
  // Look for standard XML indicators or common NLE XML root tags
  const isXml = trimmed.startsWith('<') || 
                trimmed.includes('<?xml') || 
                trimmed.includes('<xmeml') || 
                trimmed.includes('<sequence') || 
                trimmed.includes('<finalcutproject>') ||
                trimmed.includes('<premiereData>');

  if (!isXml) {
     throw new Error("Invalid format. Only FCP7 / Premiere Pro XML files are supported.");
  }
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

// Helper to merge AV types (e.g., V + A = A/V)
const mergeTypes = (type1: string, type2: string): string => {
  const t1 = type1.toUpperCase();
  const t2 = type2.toUpperCase();
  
  const hasV = t1.includes('V') || t2.includes('V');
  const hasA = t1.includes('A') || t2.includes('A');

  if (hasV && hasA) return 'A/V';
  if (hasV) return 'V';
  if (hasA) return 'A';
  return t1; // Fallback
};

// Consolidate overlapping events on the same tape AND same file
const consolidateEvents = (entries: PullListEntry[], frameRate: FrameRate): PullListEntry[] => {
  // 1. Group by File Name (Description) OR Tape Name if Description is missing
  const bySource: Record<string, PullListEntry[]> = {};
  
  entries.forEach(e => {
    // Determine the Grouping Key
    let rawKey = e.description;
    const isDescEmpty = !rawKey || rawKey.trim() === "" || rawKey.toLowerCase() === "unknown";

    if (isDescEmpty) {
      const isTapeEmpty = !e.tapeName || e.tapeName.trim() === "" || e.tapeName.toLowerCase() === "unknown";
      // If description is bad, try tape name. If tape name is also bad, mark as UNKNOWN_SOURCE
      if (!isTapeEmpty) {
         rawKey = e.tapeName;
      } else {
         rawKey = "UNKNOWN_SOURCE";
      }
    }

    // Normalize: Trim and collapse multiple spaces to ensure consistent grouping
    const normalizedKey = rawKey.trim().replace(/\s+/g, ' ');
    
    if (!bySource[normalizedKey]) bySource[normalizedKey] = [];
    
    // Important: Update the entry's description to match the normalized key
    // This ensures the UI and CSV export group them under the exact same header.
    bySource[normalizedKey].push({ ...e, description: normalizedKey });
  });

  const consolidated: PullListEntry[] = [];

  Object.values(bySource).forEach(sourceEntries => {
    if (sourceEntries.length === 0) return;

    // 2. Sort by Source IN Frame
    sourceEntries.sort((a, b) => {
       const inA = timecodeToFrames(a.sourceIn, frameRate);
       const inB = timecodeToFrames(b.sourceIn, frameRate);
       return inA - inB;
    });

    // 3. Merge Loop
    // We iterate through sorted entries and merge any that overlap or touch.
    const merged: PullListEntry[] = [];
    let currentMerge = sourceEntries[0];
    // Cache frames to avoid repeated calculations
    let currentMergeOutFrame = timecodeToFrames(currentMerge.sourceOut, frameRate);

    for (let i = 1; i < sourceEntries.length; i++) {
      const nextEntry = sourceEntries[i];
      const nextInFrame = timecodeToFrames(nextEntry.sourceIn, frameRate);
      const nextOutFrame = timecodeToFrames(nextEntry.sourceOut, frameRate);

      // Check for overlap or contiguity (Next Start <= Current End)
      // Since we sorted by IN, Next Start is always >= Current Start.
      // If Next Start is <= Current End, they touch or overlap.
      if (nextInFrame <= currentMergeOutFrame) {
        // Overlap detected: Merge logic
        
        // 1. Extend Out point if next entry ends later
        // This ensures we always get the "latest timecode" as requested
        if (nextOutFrame > currentMergeOutFrame) {
          currentMergeOutFrame = nextOutFrame;
          // Re-calculate Timecode string for the new Out point
          // Maintain drop-frame format consistency from the original entry
          const useDrop = isDropFrame(currentMerge.sourceOut, frameRate);
          currentMerge.sourceOut = framesToTimecode(currentMergeOutFrame, frameRate, useDrop);
        }
        
        // 2. Merge AV Type (e.g. V + A = A/V)
        // Always merge types if they overlap, even if one is fully contained in the other.
        currentMerge.avType = mergeTypes(currentMerge.avType, nextEntry.avType);
        
      } else {
        // No overlap: Commit current merge and start a new one
        merged.push(currentMerge);
        currentMerge = nextEntry;
        currentMergeOutFrame = nextOutFrame;
      }
    }
    // Commit the final entry
    merged.push(currentMerge);
    
    consolidated.push(...merged);
  });

  return consolidated;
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
      const errorMessage = errorData.error || response.statusText;
      
      // Check for specific Overloaded/503 errors and make them user friendly
      if (errorMessage.toLowerCase().includes('overloaded') || response.status === 503) {
         throw new Error("Google's AI servers are currently experiencing high global traffic. We are retrying your request automatically, but if this persists, please try again in a minute.");
      }

      throw new Error(errorMessage || `Server Error: ${response.status}`);
    }

    const parsed = await response.json();

    if (!parsed.entries || !Array.isArray(parsed.entries)) {
        throw new Error("Unexpected response format from server.");
    }

    if (parsed.entries.length === 0) {
        throw new Error("No valid edit events were found. Please verify the file content.");
    }

    // 3. Validating and Normalizing Data
    const normalizedEntries: PullListEntry[] = parsed.entries.map((entry: any, index: number) => {
      // Fallback for missing tape name to ensure parsing logic has data
      const tape = entry.tapeName || "";
      
      if (!entry.sourceIn) throw new Error(`Row ${index + 1}: Missing Source IN`);
      if (!entry.sourceOut) throw new Error(`Row ${index + 1}: Missing Source OUT`);
      
      // Validate format
      validateTimecode(entry.sourceIn, frameRate);
      validateTimecode(entry.sourceOut, frameRate);
      
      // Default to V if missing, or trust AI
      const type = entry.avType || "V";

      return {
        tapeName: tape,
        sourceIn: entry.sourceIn.trim(),
        sourceOut: entry.sourceOut.trim(),
        avType: type,
        description: entry.description || ""
      };
    });

    // 4. Apply Handles FIRST (Client Side Business Logic)
    // We apply handles before consolidation. This ensures that if two clips are close enough
    // that their handles overlap (e.g., 10 frames apart), they will be merged into a single pull.
    const entriesWithHandles = normalizedEntries.map((entry) => {
      try {
        // Apply 1 second handles
        return {
          ...entry,
          sourceIn: applyHandle(entry.sourceIn, frameRate, -1),
          sourceOut: applyHandle(entry.sourceOut, frameRate, 1)
        };
      } catch (err: any) {
        console.warn(`Error applying handles for tape ${entry.tapeName}: ${err.message}`);
        return entry;
      }
    });

    // 5. Consolidate Overlapping Events (Merge A+V, J-Cuts, Overlapping Handles)
    const consolidatedEntries = consolidateEvents(entriesWithHandles, frameRate);

    return consolidatedEntries;

  } catch (error: any) {
    // Passthrough specific validation errors
    if (error.message.startsWith("Row") || error.message.startsWith("File Validation") || error.message.startsWith("No valid edit") || error.message.includes("Google's AI")) {
      throw error;
    }
    
    console.error("XML Parsing Error:", error);
    throw new Error(error.message || "Failed to process file. Please try again.");
  }
};