import { GoogleGenAI, Type } from "@google/genai";

const SYSTEM_INSTRUCTION = `
You are an expert Video Post-Production Assistant specialized in parsing Final Cut Pro 7 XML (xmeml), Adobe Premiere Pro XML, and Avid XML files (including FilmScribe).

Your task is to extract specific data points to create a "Pull List".

**CRITICAL VALIDATION STEP - READ FIRST:**
Scan the XML content for "Optical" clips. 
- Look for an <OpticalList> node.
- Look for any <Event> or item with an attribute Type="Optical".
- Look for <ListType>Optical</ListType>.

**IF YOU FIND ANY OPTICALS:**
- **STOP PARSING.** 
- Return a JSON object with "hasOpticals": true. 
- Do not return any entries. The existence of opticals means the list is invalid for this workflow.

**IF NO OPTICALS ARE FOUND:**
- Proceed to parse the XML according to the rules below. Set "hasOpticals": false.

Parsing Rules (Only if hasOpticals is false):

**1. GENERAL XML (FCP7 / Premiere):**
- **TAPE NAME**: Look for <reel><name>. If missing, check <file><name> or the clip's <name>.
- **TIMECODES**: 
  - Locate the source file's start timecode.
  - Add the <in> and <out> frame offsets.
  - Ensure output is HH:MM:SS:FF.
- **TYPE**: Determine if it is Audio, Video, or Both based on track names or parent tags.
- **DESCRIPTION**: Prefer <file><name>. If missing, use the <clipitem><name>. Remove file extensions.

**2. AVID FILM SCRIBE XML (<FilmScribeFile>):**
- Process <AssembleList> and <CutList>. 
- **Type**: Check <ListHead><Tracks>. "V" = Video, "A" = Audio.
- **Event**: <Events><Event>.
- **Tape Name**: <Source><TapeName> or <Master><ReelNum>.
- **File Name**: <Source><ClipName>.
- **Source In**: <Source><Start><Timecode Type="Start TC">.
- **Source Out**: <Source><End><Timecode Type="Start TC">.

**3. GENERIC AVID LIST PATTERNS:**
- Treat tags case-insensitively.
- Fallback tags: <Event>, <SrcStart>, <SrcEnd>, <Tape>, <ClipName>.

**4. FILTERING:**
- **IGNORE** events that lack BOTH a Tape Name AND a File Name.
- **IGNORE** generators (Slug, Black, Filler, Bars, Tone). 
- **INCLUDE** events with valid Source Timecode.

Output Format:
Return a JSON object with "hasOpticals" (boolean) and "entries" (array).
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
                hasOpticals: { type: Type.BOOLEAN, description: "True if <OpticalList> or Type='Optical' is found." },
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