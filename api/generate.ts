import { GoogleGenAI, Type } from "@google/genai";

const SYSTEM_INSTRUCTION = `
You are an expert Video Post-Production Assistant specialized in parsing video edit lists including CMX3600 EDL, Final Cut Pro 7 XML (xmeml), Tab-delimited/CSV spreadsheets, and Assemble List text reports.

Your task is to extract specific data points to create a "Pull List" for a production house.
You must accurately identify the following for each event:
1. Tape Name / Reel ID.
2. Source Timecode In.
3. Source Timecode Out.
4. Channels (Audio/Video/Both). Map to "V", "A", or "A/V".
5. Description / File Name.

Instructions by Format:

FORMAT: CMX3600 EDL
- Tape Name is typically the second column (e.g. in "001  AX  V  C", "AX" is the Tape Name).
- Ignore record timecodes.
- Description usually in comments (* FROM CLIP NAME:).

FORMAT: XML (Final Cut Pro 7 / Premiere Pro)
- Iterate through <clipitem> elements inside <track> or <sequence>.
- Tape Name: Look for <reel><name>. If missing, look for <file><name> or <name>.
- Source In/Out: 
  - Prefer <in> and <out> tags representing the source media time.
  - If tags are frame counts, use the provided Frame Rate Context to calculate timecode, or look for explicit <timecode> string tags if available. 
  - Ensure output is HH:MM:SS:FF.
- Type: Determine based on the <media> parent tag (video/audio).
- Description: Use <name> of the clipitem or <file><name>.

FORMAT: Tabbed List / CSV / Columnar
- Identify the header row. Look for columns like "Tape", "Reel", "Source In", "TC In", "In", "Out", "Name", "Clip", "File Name".
- Extract data corresponding to these columns.
- Ignore header rows in the output.
- Map "File Name" or "Clip Name" to the description field.

FORMAT: Assemble Lists / Text Reports
- These files often look like printed reports with fixed spacing.
- Look for "Clip Name" or "File Name" columns.
- Identify Timecodes: If multiple timecodes exist on a line, identify the Source pair vs the Record pair.
  - Usually, Source timecodes are associated with the Clip/File Name.
  - If there is a 'Start TC' header, use that as Source In. Use the next timecode or calculate Out based on duration if needed.
- If Tape Name is missing, return "UNKNOWN" or derive from the list header (e.g., "Assemble List for V1").

General Rules:
- Do not invent timecodes.
- Ensure all timecodes follow the format HH:MM:SS:FF or HH:MM:SS;FF.
- Consistent Tape Names: Ensure the Tape Name is extracted exactly as it appears.
- A/V Type: If the list separates V1 and A1 tracks (like an Assemble List), label them "V" or "A" accordingly.
`;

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
    
    Parse the following video edit list content and extract the edit events.
    Detect the format (EDL, XML, Columnar, or Assemble List) automatically based on the content.
    Return a clean list of events containing Tape Name, Source In, Source Out, Type, and Description.
    
    For "Assemble List" text reports:
    - If Tape Name is not in a column but in a header (e.g. "List for V1"), you can use that or "UNKNOWN".
    - Prioritize "File Name" or "Clip Name" for the description field.
    
    FILE CONTENT:
    ${edlContent}
  `;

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
                  description: { type: Type.STRING, description: "File Name or Clip Name" }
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
      return res.status(500).json({ error: "The AI service returned an empty response." });
    }

    const parsed = JSON.parse(jsonText);
    return res.status(200).json(parsed);

  } catch (error: any) {
    console.error("API Route Error:", error);
    return res.status(500).json({ error: error.message || "Internal Server Error" });
  }
}