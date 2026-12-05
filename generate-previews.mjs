#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const MD_PATH = path.resolve(process.cwd(), process.argv[2] || 'colours.md');
const PREVIEW_DIR = path.join(path.dirname(MD_PATH), 'previews');

const DEFAULT_PALETTE = [
  '#ff6b6b', '#ff9f43', '#feca57', '#d4ff59',
  '#48dbfb', '#1dd1a1', '#54a0ff', '#9b72ff',
  '#ff9ff3', '#ff6b9d', '#00d2d3', '#7bed9f',
  '#70a1ff', '#eccc68', '#ffa502', '#c56cf0',
];

const DEFAULT_THEME = {
  'bg': '#000000',
  'text': '#ffffff',
  'borders': '#ffffff',
  'main-bg': '#000000',
  'main-text': '#ffffff',
  'status-bg': '#000000',
  'status-text': '#ffffff',
  'input-bg': '#000000',
  'input-text': '#ffffff',
  'muted-text': '#888888',
  'system-text': '#aaaaaa',
  'error-text': '#ff5555',
  'palette': [...DEFAULT_PALETTE],
};

function resolveTheme(patch) {
  const next = { ...DEFAULT_THEME, palette: [...DEFAULT_PALETTE] };
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'palette' && Array.isArray(v) && v.length > 0) {
      next.palette = [...v];
    } else if (k in next && typeof v === 'string') {
      next[k] = v;
    }
  }
  // Match SilentMode Chat cascading rules for minimal themes
  if ('bg' in patch) {
    if (!('main-bg' in patch)) next['main-bg'] = patch.bg;
    if (!('status-bg' in patch)) next['status-bg'] = patch.bg;
    if (!('input-bg' in patch)) next['input-bg'] = patch.bg;
  }
  if ('text' in patch) {
    if (!('main-text' in patch)) next['main-text'] = patch.text;
    if (!('status-text' in patch)) next['status-text'] = patch.text;
    if (!('input-text' in patch)) next['input-text'] = patch.text;
  }
  return next;
}

function slugify(rawTitle) {
  return rawTitle
    .replace(/^\d+\.\s*/, '')
    .replace(/\s*\([^)]*\)/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'theme';
}

function cleanLabel(rawTitle) {
  return rawTitle.replace(/^\d+\.\s*/, '').trim();
}

function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildSvg(theme, title) {
  const pal = theme.palette;
  const pick = (i) => pal[i % pal.length];

  // Build palette swatches across the bottom of the chat box
  const count = pal.length;
  const startX = 82;
  const availW = 574;
  const gap = 4;
  const swatchW = Math.max(6, Math.min(32, Math.floor((availW - gap * Math.max(0, count - 1)) / Math.max(1, count))));

  const swatches = pal.map((hex, i) => {
    const x = startX + i * (swatchW + gap);
    return `  <rect x="${x}" y="188" width="${swatchW}" height="10" rx="2" fill="${esc(hex)}" />`;
  }).join('\n');

  const font = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace";

  return `<svg xmlns="http://www.w3.org/2000/svg" width="680" height="264" viewBox="0 0 680 264" role="img" aria-label="${esc(title)} colour scheme preview">
  <title>${esc(title)}</title>
  <rect x="0" y="0" width="680" height="264" rx="10" fill="${esc(theme.bg)}" />

  <!-- Top Status Box -->
  <rect x="12" y="12" width="656" height="32" rx="8" fill="${esc(theme['status-bg'])}" stroke="${esc(theme.borders)}" stroke-width="1.2" />
  <text x="24" y="32" font-family="${font}" font-size="12" fill="${esc(theme['status-text'])}" xml:space="preserve">CONNECTED | Room: lounge | 3 users (across 2 servers) | alice | AES</text>

  <!-- Middle Chat Log Box -->
  <rect x="12" y="52" width="656" height="156" rx="8" fill="${esc(theme['main-bg'])}" stroke="${esc(theme.borders)}" stroke-width="1.2" />

  <text x="24" y="74" font-family="${font}" font-size="12" xml:space="preserve"><tspan fill="${esc(theme['muted-text'])}">[12:04:11] </tspan><tspan fill="${esc(pick(0))}">&lt;alice&gt;</tspan><tspan fill="${esc(theme['main-text'])}"> Anyone online?</tspan></text>

  <text x="24" y="94" font-family="${font}" font-size="12" xml:space="preserve"><tspan fill="${esc(theme['muted-text'])}">[12:04:19] </tspan><tspan fill="${esc(pick(4))}">&lt;bob&gt;</tspan><tspan fill="${esc(theme['main-text'])}"> Yep, syncing cleanly across nodes.</tspan></text>

  <text x="24" y="114" font-family="${font}" font-size="12" xml:space="preserve"><tspan fill="${esc(theme['muted-text'])}">[12:04:25] </tspan><tspan fill="${esc(pick(7))}">&lt;carol&gt;</tspan><tspan fill="${esc(theme['muted-text'])}"> [E2E:work]</tspan><tspan fill="${esc(theme['main-text'])}"> Private message decrypted.</tspan></text>

  <text x="24" y="134" font-family="${font}" font-size="12" xml:space="preserve"><tspan fill="${esc(theme['muted-text'])}">[12:04:31] </tspan><tspan fill="${esc(theme['system-text'])}">Joined room "lounge" (hash: 9f4c2a1b...)</tspan></text>

  <text x="24" y="154" font-family="${font}" font-size="12" xml:space="preserve"><tspan fill="${esc(theme['muted-text'])}">[12:04:38] </tspan><tspan fill="${esc(theme['muted-text'])}" font-style="italic">decryption failed</tspan></text>

  <text x="24" y="174" font-family="${font}" font-size="12" xml:space="preserve"><tspan fill="${esc(theme['muted-text'])}">[12:04:44] </tspan><tspan fill="${esc(theme['error-text'])}">Server error: Rate limit exceeded.</tspan></text>

  <!-- Handle Palette Strip -->
  <text x="24" y="197" font-family="${font}" font-size="10" fill="${esc(theme['muted-text'])}">palette:</text>
${swatches}

  <!-- Bottom Input Box -->
  <rect x="12" y="216" width="656" height="36" rx="8" fill="${esc(theme['input-bg'])}" stroke="${esc(theme.borders)}" stroke-width="1.2" />
  <text x="24" y="238" font-family="${font}" font-size="12" fill="${esc(theme['input-text'])}" xml:space="preserve"><tspan font-weight="bold">&gt;</tspan> Hello from SilentMode</text>
  <rect x="192" y="227" width="7" height="14" fill="${esc(theme['input-text'])}" opacity="0.8" />
</svg>
`;
}

const originalMd = fs.readFileSync(MD_PATH, 'utf8');
const eol = originalMd.includes('\r\n') ? '\r\n' : '\n';
fs.mkdirSync(PREVIEW_DIR, { recursive: true });

const usedSlugs = new Set();
let generatedCount = 0;

// Match each ### theme section up to the next ##/### heading or EOF
const sectionRe = /(^###\s+([^\r\n]+)\r?\n)([\s\S]*?)(?=^#{2,3}\s|(?![\s\S]))/gm;

const updatedMd = originalMd.replace(sectionRe, (fullMatch, header, rawTitle, body) => {
  const cmdMatch = body.match(/```[^\r\n]*\r?\n\/colou?r\s+(\{[^\r\n]+\})\r?\n```/);
  if (!cmdMatch) return fullMatch;

  let parsed;
  try {
    parsed = JSON.parse(cmdMatch[1]);
  } catch (err) {
    console.error(`[skip] Invalid JSON in "${rawTitle}": ${err.message}`);
    return fullMatch;
  }

  let slug = slugify(rawTitle);
  let suffix = 2;
  while (usedSlugs.has(slug)) {
    slug = `${slugify(rawTitle)}-${suffix++}`;
  }
  usedSlugs.add(slug);

  const label = cleanLabel(rawTitle);
  const theme = resolveTheme(parsed);
  const svg = buildSvg(theme, label);
  const svgFile = path.join(PREVIEW_DIR, `${slug}.svg`);
  fs.writeFileSync(svgFile, svg, 'utf8');
  generatedCount++;

  const imgLine = `![${label} preview](previews/${slug}.svg)`;
  const existingImgRe = /^!\[[^\]]*\]\(previews\/[^)]+\)$/m;

  let nextBody;
  if (existingImgRe.test(body)) {
    nextBody = body.replace(existingImgRe, imgLine);
  } else {
    nextBody = body.replace(/(```[^\r\n]*\r?\n\/colou?r\s+\{)/, `${imgLine}${eol}${eol}$1`);
  }

  return `${header}${nextBody}`;
});

fs.writeFileSync(MD_PATH, updatedMd, 'utf8');
console.log(`Generated ${generatedCount} SVG previews in ${path.relative(process.cwd(), PREVIEW_DIR)}/ and updated ${path.basename(MD_PATH)}.`);