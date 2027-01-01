// Open in default app (round five D3, api.md §13 D): documents and media only, by extension. Main enforces it; the renderer uses it to offer the button.
// No `key` (Keynote): the hidden rule (api.md §2 Files) refuses every `.key` name, which is also what private keys are called.
const OPENABLE = new Set(['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'pages', 'numbers', 'rtf', 'csv', 'mp3', 'm4a', 'wav', 'mp4', 'mov', 'heic', 'tiff', 'bmp', 'psd'])

/** True for a file name or path whose extension (any case) is on the list. */
export const openable = (name: string) => { const base = name.slice(name.lastIndexOf('/') + 1), dot = base.lastIndexOf('.'); return dot > 0 && OPENABLE.has(base.slice(dot + 1).toLowerCase()) }
