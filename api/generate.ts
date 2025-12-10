import { GoogleGenAI, Type } from "@google/genai";

const SYSTEM_INSTRUCTION = `
You are an expert Video Post-Production Assistant specialized in parsing Final Cut Pro 7 XML (xmeml) and Adobe Premiere Pro XML files.

Your task is to extract specific data points to create a "Pull List" for a production house.
You must accurately identify the following for each event:
1. Tape Name / Reel ID.
2. Source Timecode In.
3. Source Timecode Out.
4. Channels (Audio/Video/Both). Map to "V", "A", or "A/V".
5. Description / File Name.

Instructions for XML Parsing:
- Iterate through <clipitem> elements inside <track> elements (typically inside <sequence> or <media>).
- Tape Name: Look for <reel><name>. If missing, check <file><name> or the clip's <name> if it represents a file.
- Source In/Out: 
  - Use <in> and <out> tags representing the source media time (relative to the clip's start).
  - If tags are frame counts (standard in xmeml), use the provided Frame Rate Context to convert them to HH:MM:SS:FF.
  - Look for <timecode> tags inside the <file> or <media> node to determine the start time of the source file, then add the <in> and <out> offsets.
  - Ensure output is HH:MM:SS:FF.
- Type: Determine based on the <media> parent tag (video/audio) or <track> type.
- Description: Use <name> of the clipitem or <file><name>. Prefer <file><name> as it usually represents the specific asset on disk.

General Rules:
- Do not invent timecodes.
- Ensure all timecodes follow the format HH:MM:SS:FF or HH:MM:SS;FF.
- Consistent Tape Names: Ensure the Tape Name is extracted exactly as it appears.
- Ignore generator items (slug, black, text) unless they refer to source media files.
`;

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  // Securely access the key from the server environment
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
    
    Parse the following XML content and extract the edit events.
    Return a clean list of events containing Tape Name, Source In, Source Out, Type, and Description.
    
    Prioritize "File Name" or "Clip Name" for the description field.
    
    FILE CONTENT:
    ${edlContent}
  `;

    const generateConfig = {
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
                  description: { type: Type.STRING, description: "File Name or Clip Name" }
                },
                required: ["tapeName", "sourceIn", "sourceOut", "avType", "description"]
              }
            }
          }
        }
      }
    };

    let response;
    let lastError;
    const MAX_RETRIES = 5;

    // Retry Loop for 503/Overloaded errors
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        response = await ai.models.generateContent(generateConfig);
        break; // Success, exit loop
      } catch (error: any) {
        lastError = error;
        // Check for 503 Service Unavailable or specific overload messages
        const isOverloaded = error.status === 503 || 
                             error.status === 429 || 
                             (error.message && error.message.toLowerCase().includes('overloaded'));

        if (isOverloaded && attempt < MAX_RETRIES) {
          // Exponential backoff: 2000ms start (2s, 4s, 8s, 16s...)
          const waitTime = 2000 * Math.pow(2, attempt - 1);
          console.warn(`Gemini Model Overloaded (Attempt ${attempt}). Retrying in ${waitTime}ms...`);
          await delay(waitTime);
          continue;
        }
        
        // If not a transient error or retries exhausted, throw it up
        throw error;
      }
    }

    const jsonText = response?.text;
    if (!jsonText) {
      return res.status(500).json({ error: "The AI service returned an empty response." });
    }

    const parsed = JSON.parse(jsonText);
    return res.status(200).json(parsed);

  } catch (error: any) {
    console.error("API Route Error:", error);
    // Provide a clean error message to the client
    const msg = error.message || "Internal Server Error";
    return res.status(500).json({ error: msg });
  }
}