import { FrameRate, PullListEntry } from "../types";
import { applyHandle, timecodeToFrames, framesToTimecode, isDropFrame } from "../utils/timecodeHelper";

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
    
    // Normalize "Unknown" variants to a single key for cleaner grouping
    const isDescEmpty = !rawKey || rawKey.trim() === "" || rawKey === "UNKNOWN_SOURCE" || rawKey.includes("[NO SOURCE TC]");

    if (isDescEmpty) {
      const isTapeEmpty = !e.tapeName || e.tapeName.trim() === "" || e.tapeName === "UNKNOWN_TAPE";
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
    const merged: PullListEntry[] = [];
    let currentMerge = sourceEntries[0];
    let currentMergeOutFrame = timecodeToFrames(currentMerge.sourceOut, frameRate);

    for (let i = 1; i < sourceEntries.length; i++) {
      const nextEntry = sourceEntries[i];
      const nextInFrame = timecodeToFrames(nextEntry.sourceIn, frameRate);
      const nextOutFrame = timecodeToFrames(nextEntry.sourceOut, frameRate);

      // Check for overlap or contiguity
      if (nextInFrame <= currentMergeOutFrame) {
        // Overlap detected
        if (nextOutFrame > currentMergeOutFrame) {
          currentMergeOutFrame = nextOutFrame;
          const useDrop = isDropFrame(currentMerge.sourceOut, frameRate);
          currentMerge.sourceOut = framesToTimecode(currentMergeOutFrame, frameRate, useDrop);
        }
        currentMerge.avType = mergeTypes(currentMerge.avType, nextEntry.avType);
      } else {
        // No overlap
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

// Main Parsing Function
export const parseXML = async (content: string, frameRate: FrameRate): Promise<PullListEntry[]> => {
  return new Promise((resolve, reject) => {
    try {
      console.log("Starting XML Parse...");
      const parser = new DOMParser();
      const xmlDoc = parser.parseFromString(content, "text/xml");

      const parseError = xmlDoc.getElementsByTagName("parsererror");
      if (parseError.length > 0) {
        console.error("DOMParser Error:", parseError[0].textContent);
        throw new Error("Invalid XML structure. The file could not be read as XML.");
      }

      // Robustly find clipitems (handle potential namespace issues or deep nesting)
      const clipitems = Array.from(xmlDoc.getElementsByTagName("clipitem"));
      
      console.log(`Debug: Found ${clipitems.length} <clipitem> tags.`);

      const rawEntries: PullListEntry[] = [];
      let skippedCount = 0;

      for (const clip of clipitems) {
        // --- 1. Generator Filter (Loosened) ---
        const id = (clip.getAttribute("id") || "").toLowerCase();
        
        // Try to find name in <name> tag, strictly direct child if possible, but fallback to any name
        const nameNode = clip.getElementsByTagName("name")[0];
        const clipName = nameNode ? (nameNode.textContent || "").trim() : "";
        const lowerName = clipName.toLowerCase();

        // Strict check for common generator names (exact match)
        const isStrictGeneratorName = 
          lowerName === "slug" || 
          lowerName === "text" || 
          lowerName === "black" || 
          lowerName === "generic" || 
          lowerName === "bars and tone" || 
          lowerName === "color matte";
        
        // Check ID for obvious generator markers
        const isGeneratorID = id.includes("slug") || id.includes("generator");

        // Specific check: If the name contains "text" but looks like a file (e.g. "Context.mov"), keep it.
        // Only filter "text" if it is exactly "text" or ID implies generator.

        if (isStrictGeneratorName || isGeneratorID) {
          console.log(`Skipping Generator: ID=[${id}] Name=[${clipName}]`);
          skippedCount++;
          continue;
        }

        // --- 2. Determine Media Type ---
        let type = "V"; // Default to V if hierarchy is messy
        let parent = clip.parentNode;
        // Traverse up up to 5 levels to find media type
        let depth = 0;
        while (parent && depth < 5) {
           const nodeName = parent.nodeName.toLowerCase();
           if (nodeName === "audio") {
             type = "A";
             break;
           }
           if (nodeName === "video") {
             type = "V";
             break;
           }
           if (nodeName === "media" || nodeName === "sequence") {
             break;
           }
           parent = parent.parentNode;
           depth++;
        }

        // --- 3. Cascading Data Extraction ---
        let fileName = "";
        let tapeName = "";
        let startTC = "";

        // Strategy A: Check <file> tag (Standard)
        const fileNode = clip.getElementsByTagName("file")[0];
        if (fileNode) {
            const fnNode = fileNode.getElementsByTagName("name")[0];
            if (fnNode) fileName = fnNode.textContent || "";
            
            // File > Timecode
            const fileTCNode = fileNode.getElementsByTagName("timecode")[0];
            if (fileTCNode) {
                const str = fileTCNode.getElementsByTagName("string")[0];
                if (str) startTC = str.textContent || "";
                
                const reel = fileTCNode.getElementsByTagName("reel")[0];
                if (reel) {
                    const rName = reel.getElementsByTagName("name")[0];
                    if (rName) tapeName = rName.textContent || "";
                }
            }
        }

        // Strategy B: Check <clipitem> direct children (Premiere / Subclips)
        // If we didn't find data in <file>, or if <file> didn't exist
        if (!startTC) {
             // Look for timecode at clip level
             const directTC = clip.getElementsByTagName("timecode");
             // Iterate to find one with a string value
             for (let i = 0; i < directTC.length; i++) {
                 const str = directTC[i].getElementsByTagName("string")[0];
                 if (str && str.textContent) {
                     startTC = str.textContent;
                     // Check reel sibling
                     const reel = directTC[i].getElementsByTagName("reel")[0];
                     if (reel) {
                        const rName = reel.getElementsByTagName("name")[0];
                        if (rName) tapeName = rName.textContent || "";
                     }
                     break; // Found one, stop
                 }
             }
        }

        // Strategy C: Name Fallback
        if (!fileName) fileName = clipName;
        if (!fileName) fileName = `Clip ${id}`; // Last resort ID

        // --- 4. In/Out Calculation ---
        const inNode = clip.getElementsByTagName("in")[0];
        const outNode = clip.getElementsByTagName("out")[0];
        
        const inOffset = inNode ? parseInt(inNode.textContent || "0", 10) : 0;
        const outOffset = outNode ? parseInt(outNode.textContent || "0", 10) : 0;
        
        // Fix: Check for -1 which sometimes appears in XMLs for "entire clip"
        const safeIn = inOffset < 0 ? 0 : inOffset;
        const safeOut = outOffset < 0 ? 0 : outOffset; // Usually out is fine, but good to be safe

        // --- 5. Push Entry ---
        if (startTC) {
          try {
            const startFrames = timecodeToFrames(startTC, frameRate);
            const sourceInFrames = startFrames + safeIn;
            const sourceOutFrames = startFrames + safeOut;
            
            const useDrop = isDropFrame(startTC, frameRate);
            const finalInTC = framesToTimecode(sourceInFrames, frameRate, useDrop);
            const finalOutTC = framesToTimecode(sourceOutFrames, frameRate, useDrop);

            rawEntries.push({
              tapeName: tapeName || "UNKNOWN_TAPE",
              sourceIn: finalInTC,
              sourceOut: finalOutTC,
              avType: type,
              description: fileName
            });
          } catch (e) {
             console.warn(`Timecode Math Error for [${fileName}]:`, e);
             // Push as error entry rather than skipping
             rawEntries.push({
                tapeName: "ERROR",
                sourceIn: "00:00:00:00",
                sourceOut: "00:00:00:00",
                avType: type,
                description: `${fileName} [TC ERROR]`
             });
          }
        } else {
             // NO SOURCE TC FOUND -> Default to 00:00:00:00
             // This is crucial for fixing the "No Clips Found" error
             const defaultStart = 0; // 00:00:00:00
             const finalInTC = framesToTimecode(defaultStart + safeIn, frameRate, false);
             const finalOutTC = framesToTimecode(defaultStart + safeOut, frameRate, false);

             rawEntries.push({
                tapeName: tapeName || "UNKNOWN_TAPE",
                sourceIn: finalInTC,
                sourceOut: finalOutTC,
                avType: type,
                description: `${fileName} [NO SOURCE TC]`
            });
        }
      }
      
      console.log(`Debug: Processing Complete. Raw Entries: ${rawEntries.length}. Skipped Generators: ${skippedCount}`);

      if (rawEntries.length === 0) {
        if (clipitems.length > 0) {
            throw new Error(`Found ${clipitems.length} clips, but all were filtered out. Check if they are named 'Slug', 'Text', or 'Black'.`);
        } else {
            throw new Error("No <clipitem> tags found in XML. Please ensure this is a valid FCP7 or Premiere Pro XML export.");
        }
      }

      // 6. Apply Handles
      const entriesWithHandles = rawEntries.map(entry => {
        try {
           // Don't apply handles to error clips
           if (entry.description.includes("[TC ERROR]") || entry.description.includes("[NO SOURCE TC]")) {
               return entry;
           }
          return {
            ...entry,
            sourceIn: applyHandle(entry.sourceIn, frameRate, -1),
            sourceOut: applyHandle(entry.sourceOut, frameRate, 1)
          };
        } catch (e) {
          return entry;
        }
      });

      // 7. Consolidate
      const consolidated = consolidateEvents(entriesWithHandles, frameRate);
      
      resolve(consolidated);

    } catch (err: any) {
      console.error("XML Parser Exception:", err);
      reject(new Error(err.message || "Failed to parse XML. Check console for details."));
    }
  });
};
