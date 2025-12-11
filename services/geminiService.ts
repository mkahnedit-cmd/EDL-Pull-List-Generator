import { FrameRate, PullListEntry } from "../types";
import { applyHandle, timecodeToFrames, framesToTimecode, isDropFrame } from "../utils/timecodeHelper";

const TIMECODE_REGEX = /^\d{1,2}:\d{2}:\d{2}[:;]\d{2}$/;

const validateFileStructure = (content: string): void => {
  if (!content || content.trim().length === 0) {
    throw new Error("The uploaded file is empty.");
  }
  const trimmed = content.trim();
  // Strict XML check
  const isXml = trimmed.startsWith('<') || trimmed.includes('<?xml') || trimmed.includes('<xmeml') || trimmed.includes('<sequence');
  if (!isXml) {
     throw new Error("Invalid format. Only XML files are supported.");
  }
};

const validateTimecode = (tc: string, frameRate: FrameRate): void => {
  if (!TIMECODE_REGEX.test(tc)) {
    // If AI hallucinates a bad format, we shouldn't crash, but warn.
    console.warn(`Invalid timecode format received: "${tc}"`);
    return; 
  }
  const parts = tc.split(/[:;]/);
  const frames = parseInt(parts[3], 10);
  const maxFrames = frameRate === FrameRate.FPS_23_98 ? 24 : 30;
  if (frames >= maxFrames) {
    console.warn(`Frame count ${frames} exceeds limit for ${frameRate}fps. Timecode: ${tc}`);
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
  return t1; 
};

// Consolidate overlapping events on the same tape AND same file
const consolidateEvents = (entries: PullListEntry[], frameRate: FrameRate): PullListEntry[] => {
  const bySource: Record<string, PullListEntry[]> = {};
  
  entries.forEach(e => {
    // Grouping Key
    let rawKey = e.description;
    
    // Safety check - though API should filter these now
    if (!rawKey || rawKey === "UNKNOWN_SOURCE") return;

    // Normalize
    const normalizedKey = rawKey.trim().replace(/\s+/g, ' ');
    if (!bySource[normalizedKey]) bySource[normalizedKey] = [];
    bySource[normalizedKey].push({ ...e, description: normalizedKey });
  });

  const consolidated: PullListEntry[] = [];

  // Define Gap Threshold (5 Seconds)
  const GAP_THRESHOLD_SECONDS = 5;
  const fps = frameRate === FrameRate.FPS_23_98 ? 24 : 30;
  const gapThresholdFrames = GAP_THRESHOLD_SECONDS * fps;

  Object.values(bySource).forEach(sourceEntries => {
    if (sourceEntries.length === 0) return;

    // Sort by Source IN
    sourceEntries.sort((a, b) => {
       const inA = timecodeToFrames(a.sourceIn, frameRate);
       const inB = timecodeToFrames(b.sourceIn, frameRate);
       return inA - inB;
    });

    const merged: PullListEntry[] = [];
    let currentMerge = sourceEntries[0];
    let currentMergeOutFrame = timecodeToFrames(currentMerge.sourceOut, frameRate);

    for (let i = 1; i < sourceEntries.length; i++) {
      const nextEntry = sourceEntries[i];
      const nextInFrame = timecodeToFrames(nextEntry.sourceIn, frameRate);
      const nextOutFrame = timecodeToFrames(nextEntry.sourceOut, frameRate);

      // Check for overlap OR if the gap is small enough to bridge (<= 5 seconds)
      // If the next clip starts before [Current End + 5 seconds], we merge/bridge them.
      if (nextInFrame <= currentMergeOutFrame + gapThresholdFrames) {
        // Extend the OUT point if the next clip ends later than the current (or extended) end
        if (nextOutFrame > currentMergeOutFrame) {
          currentMergeOutFrame = nextOutFrame;
          const useDrop = isDropFrame(currentMerge.sourceOut, frameRate);
          currentMerge.sourceOut = framesToTimecode(currentMergeOutFrame, frameRate, useDrop);
        }
        currentMerge.avType = mergeTypes(currentMerge.avType, nextEntry.avType);
      } else {
        merged.push(currentMerge);
        currentMerge = nextEntry;
        currentMergeOutFrame = nextOutFrame;
      }
    }
    merged.push(currentMerge);
    consolidated.push(...merged);
  });

  return consolidated;
};

export const parseEDLWithGemini = async (
  edlContent: string,
  frameRate: FrameRate
): Promise<PullListEntry[]> => {
  
  try {
    validateFileStructure(edlContent);
  } catch (error: any) {
    throw new Error(`File Validation Error: ${error.message}`);
  }

  try {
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
      // Handle the 503 message specially if it comes through
      if (response.status === 503) {
         throw new Error("Google's AI servers are currently experiencing high global traffic. We retried automatically but they are still busy. Please try again in a minute.");
      }
      throw new Error(errorData.error || `Server Error: ${response.status} ${response.statusText}`);
    }

    const parsed = await response.json();

    // Check for specific Optical Error flag from API
    if (parsed.hasOpticals) {
      throw new Error("The uploaded XML contains 'Optical' clips. Please recreate the XML to include all clips and remove any effects that may be on a master clip.");
    }

    if (!parsed.entries || !Array.isArray(parsed.entries)) {
        throw new Error("Unexpected response format from server.");
    }

    if (parsed.entries.length === 0) {
        throw new Error("No valid edit events were found. Please verify the file content.");
    }

    // Normalizing Data
    const normalizedEntries: PullListEntry[] = parsed.entries
      .filter((entry: any) => {
          // Double check filtering of unknown/bad data
          if (!entry.description || entry.description === "UNKNOWN_SOURCE") return false;
          if (!entry.tapeName || entry.tapeName === "UNKNOWN_TAPE") return false;
          
          // Exclude "Opt. #1" specifically
          if (entry.description.trim() === "Opt. #1") return false;

          return true;
      })
      .map((entry: any) => {
        validateTimecode(entry.sourceIn, frameRate);
        validateTimecode(entry.sourceOut, frameRate);
        
        return {
          tapeName: entry.tapeName || "",
          sourceIn: entry.sourceIn.trim(),
          sourceOut: entry.sourceOut.trim(),
          avType: entry.avType || "V",
          description: entry.description || ""
        };
      });

    // Apply Handles FIRST
    const entriesWithHandles = normalizedEntries.map((entry) => {
      try {
        return {
          ...entry,
          sourceIn: applyHandle(entry.sourceIn, frameRate, -1),
          sourceOut: applyHandle(entry.sourceOut, frameRate, 1)
        };
      } catch (err: any) {
        console.warn(`Error applying handles: ${err.message}`);
        return entry;
      }
    });

    // Consolidate Overlapping Events (and bridge 5s gaps)
    const consolidatedEntries = consolidateEvents(entriesWithHandles, frameRate);

    return consolidatedEntries;

  } catch (error: any) {
    if (error.message.startsWith("Row") || error.message.startsWith("File Validation") || error.message.startsWith("No valid edit") || error.message.includes("Optical")) {
      throw error;
    }
    console.error("Gemini API Error:", error);
    throw new Error(error.message || "Failed to process file. Please try again.");
  }
};