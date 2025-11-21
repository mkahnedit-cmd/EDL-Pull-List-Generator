import { GoogleGenAI, Type } from "@google/genai";
import { FrameRate, PullListEntry } from "../types";
import { applyHandle } from "../utils/timecodeHelper";

const SYSTEM_INSTRUCTION = `
You are an expert Video Post-Production Assistant specialized in parsing CMX3600 Edit Decision Lists (EDLs).
Your task is to extract specific data points to create a "Pull List" for a production house.
You must accurately identify:
1. Source Timecode In
2. Source Timecode Out
3. Channels (Audio/Video/Both) - usually denoted as V, A, A2, AA, etc. in the EDL. Map this to "V", "A", or "A/V".
4. Description/Clip Name - This is often found in the comments following the edit line (lines starting with * FROM CLIP NAME: or just *).

Rules:
- Do not invent timecodes. Use exactly what is in the file.
- Ignore record timecodes (the second set of timecodes in a standard CMX line).
- Ignore purely black filler or gaps if requested, but generally list all source events.
- If a line looks malformed or is missing critical timecodes, skip it to avoid corrupting the list.
- Ensure all timecodes follow the format HH:MM:SS:FF or HH:MM:SS;FF.
`;

const TIMECODE_REGEX = /^\d{1,2}:\d{2}:\d{2}[:;]\d{2}$/;

const validateEDLStructure = (content: string): void => {
  if (!content || content.trim().length === 0) {
    throw new Error("The uploaded file is empty.");
  }

  const lines = content.split('\n');
  if (lines.length < 2) {
    throw new Error("The file content is too short to be a valid EDL.");
  }

  // Heuristic: Check for EDL headers or standard edit lines
  // CMX3600 edit line example: 001  AX  V  C        00:00:00:00 00:00:05:00 ...
  const hasEditLine = lines.some(line => /^\d{3,}\s+/.test(line.trim()));
  const hasHeader = lines.some(line => /^(TITLE|FCM):/.test(line.trim()));

  if (!hasEditLine && !hasHeader) {
    throw new Error("The file format is not recognized. Please ensure it is a valid CMX3600 EDL.");
  }
};

const validateTimecode = (tc: string, frameRate: FrameRate): void => {
  if (!TIMECODE_REGEX.test(tc)) {
    throw new Error(`Invalid timecode format: "${tc}". Expected HH:MM:SS:FF or HH:MM:SS;FF`);
  }

  // Frame count validation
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
  
  let apiKey: string | undefined;
  try {
    // Safely access process.env to avoid reference errors in some browser environments
    if (typeof process !== 'undefined' && process.env) {
      apiKey = process.env.API_KEY;

      // Helpful check for common variable naming mistake
      if (!apiKey && (process.env as any)['GEMINI_API_KEY']) {
        throw new Error("Configuration Error: Found 'GEMINI_API_KEY', but this app requires the variable to be named exactly 'API_KEY'. Please rename it in your Environment Variables.");
      }
    }
  } catch (e: any) {
    if (e.message && e.message.includes("Configuration Error")) {
        throw e;
    }
    console.warn("Could not access process.env:", e);
  }

  if (!apiKey) {
    throw new Error("API Key not found. Please add 'API_KEY' (exact name) to your Vercel Project Settings -> Environment Variables. IMPORTANT: You must REDEPLOY the app after adding the key.");
  }

  // 1. Pre-validation
  try {
    validateEDLStructure(edlContent);
  } catch (error: any) {
    throw new Error(`File Validation Error: ${error.message}`);
  }

  const ai = new GoogleGenAI({ apiKey });

  const prompt = `
    Frame Rate Context: ${frameRate} fps.
    
    Parse the following EDL content and extract the edit events.
    Return a clean list of events containing Source In, Source Out, Type, and Description.
    
    EDL CONTENT:
    ${edlContent}
  `;

  try {
    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: prompt,
      config: {
        systemInstruction: SYSTEM_INSTRUCTION,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            entries: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  sourceIn: { type: Type.STRING, description: "The source IN timecode (HH:MM:SS:FF)" },
                  sourceOut: { type: Type.STRING, description: "The source OUT timecode (HH:MM:SS:FF)" },
                  avType: { type: Type.STRING, description: "V, A, or A/V" },
                  description: { type: Type.STRING, description: "Clip name or comment description" }
                },
                required: ["sourceIn", "sourceOut", "avType", "description"]
              }
            }
          }
        }
      }
    });

    const jsonText = response.text;
    if (!jsonText) {
      throw new Error("The AI service returned an empty response.");
    }

    let parsed;
    try {
        parsed = JSON.parse(jsonText);
    } catch (e) {
        throw new Error("Failed to parse the AI response. The file might be too complex or malformed.");
    }

    if (!parsed.entries || !Array.isArray(parsed.entries)) {
        throw new Error("Unexpected response format from AI service.");
    }

    if (parsed.entries.length === 0) {
        throw new Error("No valid edit events were found. Please verify the EDL content.");
    }

    // 2. Post-validation & Apply Handles
    const processedEntries = parsed.entries.map((entry: PullListEntry, index: number) => {
      try {
        if (!entry.sourceIn) throw new Error("Missing Source IN");
        if (!entry.sourceOut) throw new Error("Missing Source OUT");
        
        // Validate original format
        validateTimecode(entry.sourceIn, frameRate);
        validateTimecode(entry.sourceOut, frameRate);
        
        if (!entry.avType) throw new Error("Missing A/V Type");

        // Apply 1 second handles:
        // Source In: -1 second
        // Source Out: +1 second
        return {
          ...entry,
          sourceIn: applyHandle(entry.sourceIn, frameRate, -1),
          sourceOut: applyHandle(entry.sourceOut, frameRate, 1)
        };

      } catch (err: any) {
        throw new Error(`Row ${index + 1}: ${err.message}`);
      }
    });

    return processedEntries;

  } catch (error: any) {
    // Passthrough known validation errors
    if (error.message.startsWith("Row") || error.message.startsWith("File Validation") || error.message.startsWith("No valid edit events") || error.message.includes("Configuration Error")) {
      throw error;
    }
    
    // Handle API specific errors
    if (error.message?.includes('400') || error.message?.includes('403') || error.message?.includes('401')) {
       throw new Error("AI Service Error: Access denied. Please check that your API Key is valid and set correctly as 'API_KEY' in Vercel Environment Variables.");
    }

    console.error("EDL Parsing Error:", error);
    throw new Error("Failed to parse EDL. " + (error.message || "Please check the file format or try again."));
  }
};