// This file is deprecated. Logic has been moved to the client-side.
export default function handler(req: any, res: any) {
  res.status(410).json({ error: "This endpoint is deprecated." });
}
