# Pull List Generator

Generate source-footage pull lists from Premiere Pro / Final Cut Pro 7 XML,
Avid FilmScribe Assemble and Cut List XML, or CMX 3600 EDL. The browser reads
the source directly. No API key or import server is required.

## Run locally

Use Node.js 22.12 or later.

```sh
npm ci
npm run dev
npm run check
npm test
npm run build
```

Deploy the generated `dist` directory to a static host.

## Generate a list

1. Export one timeline as XML or EDL, then choose or drop the file.
2. Set the timeline frame rate for an EDL or an XML without frame-rate metadata.
3. Generate the pull list, review any import warnings, and download Excel or PDF.

The app adds one second of handles at the nominal frame rate and clamps
preroll to zero. It combines ranges within five seconds after applying handles
when clip name, reel, and source timecode format match. Linked audio and video
in those ranges appear as A/V. Drop-frame timecode uses semicolons in the results.
Ranges preserve file and reel names independently.

Modern Final Cut Pro FCPXML uses a different format. Nested timelines,
time remaps, and nonstandard exporter dialects may need to be flattened or
checked against the source timeline before using the list for a pull.
