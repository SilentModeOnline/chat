#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = process.cwd();
const FILES = [
  { key: 'index.html', relPath: path.join('public', 'index.html') },
  { key: 'chat.mjs', relPath: path.join('public', 'cli.mjs') },
];

const HASHES_JSON_PATH = path.join(ROOT, 'hashes.json');
const SHA256SUMS_PATH = path.join(ROOT, 'SHA256SUMS');
const README_PATH = path.join(ROOT, 'README.md');

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

const hashes = {};
const sumLines = [];

for (const { key, relPath } of FILES) {
  const fullPath = path.join(ROOT, relPath);
  if (!fs.existsSync(fullPath)) {
    console.error(`Missing file: ${relPath}`);
    process.exit(1);
  }
  const digest = sha256File(fullPath);
  hashes[key] = digest;
  sumLines.push(`${digest}  ${key}`);
}

// 1. Write hashes.json (ideal for iOS Shortcuts "Get Dictionary Value")
fs.writeFileSync(HASHES_JSON_PATH, JSON.stringify(hashes, null, 2) + '\n', 'utf8');

// 2. Write SHA256SUMS (standard sha256sum format)
fs.writeFileSync(SHA256SUMS_PATH, sumLines.join('\n') + '\n', 'utf8');

// 3. Auto-update Official Release Checksums block in README.md if found
let readmeUpdated = false;
if (fs.existsSync(README_PATH)) {
  const readme = fs.readFileSync(README_PATH, 'utf8');
  const eol = readme.includes('\r\n') ? '\r\n' : '\n';
  const blockRe = /(### Official Release Checksums[\s\S]*?```text\r?\n)([\s\S]*?)(\r?\n```)/;
  if (blockRe.test(readme)) {
    const updated = readme.replace(blockRe, `$1${sumLines.join(eol)}$3`);
    fs.writeFileSync(README_PATH, updated, 'utf8');
    readmeUpdated = true;
  }
}

console.log('Generated SHA-256 hashes:');
for (const line of sumLines) {
  console.log(`  ${line}`);
}
console.log('');
console.log('Updated: hashes.json, SHA256SUMS' + (readmeUpdated ? ', README.md' : ''));