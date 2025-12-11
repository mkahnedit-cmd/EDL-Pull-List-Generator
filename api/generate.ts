import { GoogleGenAI, Type } from "@google/genai";

const SYSTEM_INSTRUCTION = `
You are an expert Video Post-Production Assistant specialized in parsing Final Cut Pro 7 XML (xmeml), Adobe Premiere Pro XML, and Avid XML files (including FilmScribe).

Your task is to extract specific data points to create a "Pull List" for a production house.
You must accurately identify the following for each event:
1. Tape Name / Reel ID.
2. Source Timecode In.
3. Source Timecode Out.
4. Channels (Audio/Video/Both). Map to "V", "A", or "A/V".
5. Description / File Name.

Parsing Rules:

**1. GENERAL XML (FCP7 / Premiere):**
- **TAPE NAME**: Look for <reel><name>. If missing, check <file><name> or the clip's <name>.
- **TIMECODES**: 
  - Locate the source file's start timecode (often in <file><timecode><string> or <timecode><string>).
  - Add the <in> and <out> frame offsets to this start time to get the actual Source In and Source Out.
  - Ensure output is HH:MM:SS:FF.
- **TYPE**: Determine if it is Audio, Video, or Both based on track names or parent tags.
- **DESCRIPTION**: Prefer <file><name>. If missing, use the <clipitem><name>. Remove file extensions like .mov, .mxf, .wav if possible for cleaner grouping.

**2. AVID FILM SCRIBE XML (<FilmScribeFile>):**
- The file may contain multiple list types: <AssembleList>, <OpticalList>, <CutList>. **YOU MUST PROCESS ALL OF THEM.**
- **Optical List Strategy**: Events inside <OpticalList> are often clips with effects. These are critical VIDEO sources. You MUST extract them. Treat their Type as "V".
- **Assemble List Strategy**: Check <ListHead><Tracks>. If "V", treat events as Video. If "A", Audio.
- **Event Location**: <Events><Event>.
- **Tape Name**: <Source><TapeName> or <Master><ReelNum> if source is empty.
- **File Name**: <Source><ClipName>.
- **Source In**: <Source><Start><Timecode Type="Start TC">.
- **Source Out**: <Source><End><Timecode Type="Start TC">.
- **Merging**: If the same event appears in multiple lists (e.g. Audio List and Video List) with the exact same timecodes, you may output them separately; the system will merge them.

**3. GENERIC AVID LIST PATTERNS:**
- Treat tags **case-insensitively**.
- If standard tags are absent, search for:
  - **New Entry**: <Event> or <EVENT>
  - **Source In**: <SrcStart> or <Start>
  - **Source Out**: <SrcEnd> or <End>
  - **Tape Name**: <Tape> or <Reel>
  - **File Name**: <ClipName>, <Name>, or <SourceName>

**4. CRITICAL FILTERING:**
- **IGNORE** events that lack BOTH a Tape Name AND a File Name.
- **IGNORE** generators ONLY if they are explicitly named "Slug", "Black", "Filler", "Bars", or "Tone". 
- **INCLUDE** events that have a valid Source Timecode, even if the Clip Name looks like an effect (e.g., "Resize", "Color Correction", "Dissolve"). If it has a source timecode, it refers to media we need to pull.

Output Format:
Return a JSON object with a single property "entries" containing an array of objects.
`;

// Helper for exponential backoff
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  // Securely access the key
  const apiKey = process.env.API_KEY || process.env.GEMINI_API_KEY;

  if (!apiKey) {
    console.error("API Key missing in server environment.");
    return res.status(500).json({ error: "Server configuration error: API_KEY is missing." });
  }

  try {
    const { edlContent, frameRate } = req.body;

    if (!edlContent) {
      return res.status(400).json({ error: "Content is required." });
    }

    const ai = new GoogleGenAI({ apiKey });

    const prompt = `
    Frame Rate Context: ${frameRate} fps.
    
    Parse the following XML content and extract the edit events into a Pull List.
    STRICTLY FOLLOW THE SYSTEM INSTRUCTIONS.
    
    FILE CONTENT:
    ${edlContent}
  `;

    // Retry Logic for 503 Overloaded errors
    let lastError;
    const MAX_RETRIES = 5;
    const BASE_DELAY = 2000; // 2 seconds

    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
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
                      tapeName: { type: Type.STRING, description: "The Reel ID or Tape Name" },
                      sourceIn: { type: Type.STRING, description: "The source IN timecode (HH:MM:SS:FF)" },
                      sourceOut: { type: Type.STRING, description: "The source OUT timecode (HH:MM:SS:FF)" },
                      avType: { type: Type.STRING, description: "V, A, or A/V" },
                      description: { type: Type.STRING, description: "File Name or Clip Name (Cleaned)" }
                    },
                    required: ["tapeName", "sourceIn", "sourceOut", "avType", "description"]
                  }
                }
              }
            }
          }
        });

        const jsonText = response.text;
        if (!jsonText) {
          throw new Error("Empty response from AI");
        }

        const parsed = JSON.parse(jsonText);
        return res.status(200).json(parsed);

      } catch (error: any) {
        lastError = error;
        // Check if it's a 503 or 429 (Too Many Requests)
        const isOverloaded = error.message?.includes('503') || error.message?.includes('429') || error.status === 503;
        
        if (isOverloaded && attempt < MAX_RETRIES - 1) {
          const delay = BASE_DELAY * Math.pow(2, attempt);
          console.warn(`Model overloaded. Retrying in ${delay}ms... (Attempt ${attempt + 1}/${MAX_RETRIES})`);
          await wait(delay);
          continue;
        }
        
        // If it's not a recoverable error, break loop
        if (!isOverloaded) break;
      }
    }

    // If we get here, all retries failed
    console.error("API Route Failed after retries:", lastError);
    const isOverloaded = lastError?.message?.includes('503') || lastError?.status === 503;
    const status = isOverloaded ? 503 : 500;
    const message = isOverloaded 
      ? "The AI model is currently overloaded. Please try again in a moment." 
      : (lastError.message || "Internal Server Error");

    return res.status(status).json({ error: message });

  } catch (error: any) {
    console.error("API Route Fatal Error:", error);
    return res.status(500).json({ error: error.message || "Internal Server Error" });
  }
}