import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const errors = [];
const check = (rel, label) => {
  if (!fs.existsSync(path.join(ROOT, rel))) errors.push(`Missing ${label}: ${rel}`);
};

const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
if (manifest.manifest_version !== 3) errors.push('manifest_version must be 3');
for (const [k, v] of Object.entries(manifest.icons || {})) check(v, `icon ${k}`);
check(manifest.action?.default_popup, 'popup HTML');
check(manifest.background?.service_worker, 'service worker');
check('src/offscreen/offscreen.html', 'offscreen HTML');
check('src/offscreen/offscreen.js', 'offscreen JS');
for (const cs of manifest.content_scripts || []) for (const js of cs.js || []) check(js, 'content script');

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(f));
    else if (/\.(js|html|css)$/.test(e.name)) out.push(f);
  }
  return out;
}

const files = walk(path.join(ROOT, 'src'));
const importRe = /\bfrom\s+['"](\.[^'"]+)['"]/g;
for (const file of files) {
  const content = fs.readFileSync(file, 'utf8');
  if (/AIza[0-9A-Za-z_-]{30,}/.test(content)) errors.push(`Hardcoded secret in ${file}`);
  if (file.endsWith('.js')) {
    importRe.lastIndex = 0;
    let m;
    while ((m = importRe.exec(content)) !== null) {
      if (!fs.existsSync(path.resolve(path.dirname(file), m[1]))) {
        errors.push(`Unresolved import in ${path.relative(ROOT, file)}: ${m[1]}`);
      }
    }
  }
}

if (errors.length > 0) {
  console.error('CLIPSNAP VERIFY FAILED:\n' + errors.map((e) => '  ✗ ' + e).join('\n'));
  process.exit(1);
}
console.log(`✓ ClipSnap MV3 verified (${files.length} source files, 0 errors)`);
