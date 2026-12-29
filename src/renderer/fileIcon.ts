import seti from './seti/seti.json'

// VS Code's Seti file icons (specs/file-explorer.md row 4): whole name, then the longest extension, then the language.
const { icons, fileNames, fileExtensions, languageIds } = seti as unknown as {
  file: string; icons: Record<string, [char: string, color: string]>
  fileNames: Record<string, string>; fileExtensions: Record<string, string>; languageIds: Record<string, string>
}

// Seti reaches the common types only through a language. VS Code takes this table from its language extensions.
// shortcut: the everyday extensions only, add a row when a file shows the plain default icon.
const LANG: Record<string, string> = {
  ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'typescriptreact', js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascriptreact',
  json: 'json', jsonc: 'jsonc', jsonl: 'jsonl', md: 'markdown', markdown: 'markdown', css: 'css', scss: 'scss', sass: 'sass', less: 'less', html: 'html', htm: 'html',
  xml: 'xml', svg: 'xml', yml: 'yaml', yaml: 'yaml', py: 'python', rb: 'ruby', rs: 'rust', go: 'go', java: 'java', kt: 'kotlin', swift: 'swift', c: 'c', cpp: 'cpp', cc: 'cpp',
  cs: 'csharp', php: 'php', lua: 'lua', r: 'r', dart: 'dart', vue: 'vue', sql: 'sql', sh: 'shellscript', bash: 'shellscript', zsh: 'shellscript', ps1: 'powershell', bat: 'bat',
  tex: 'latex', tf: 'terraform', ex: 'elixir', exs: 'elixir', hs: 'haskell', pl: 'perl', m: 'objective-c', mm: 'objective-cpp', properties: 'properties', gradle: 'gradle'
}
const LANG_NAME: Record<string, string> = {
  dockerfile: 'dockerfile', makefile: 'makefile', '.gitignore': 'ignore', '.npmignore': 'ignore', '.dockerignore': 'ignore', '.env': 'dotenv',
  'docker-compose.yml': 'dockercompose', 'docker-compose.yaml': 'dockercompose', 'compose.yml': 'dockercompose', 'compose.yaml': 'dockercompose'
}

// Own keys only: a file can be named `constructor`.
const at = <T>(o: Record<string, T>, k: string | undefined) => (k !== undefined && Object.hasOwn(o, k) ? o[k] : undefined)

export function fileIcon(fileName: string): [char: string, color: string] {
  const name = fileName.toLowerCase()
  const parts = name.split('.')
  let def = at(fileNames, name)
  for (let i = 1; !def && i < parts.length; i++) def = at(fileExtensions, parts.slice(i).join('.'))
  def ??= at(languageIds, at(LANG_NAME, name) ?? (name.startsWith('.env.') ? 'dotenv' : parts.length > 1 ? at(LANG, parts[parts.length - 1]) : undefined))
  return at(icons, def) ?? icons[seti.file]
}
