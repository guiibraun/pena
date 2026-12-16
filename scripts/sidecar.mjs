// Compile the server for this machine, named as Tauri's externalBin wants: binaries/pena-server-<target triple>[.exe]
// Also packs the ~28k SVG icon files into 6 .json.gz bundles so Tauri/NSIS/DMG don't copy & compress 28k tiny files.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ICON_LIBS = {
  'lucide-static/icons': 'lucide',
  'feather-icons/dist/icons': 'feather',
  '@phosphor-icons/core/assets/regular': 'phosphor',
  '@material-symbols/svg-400/outlined': 'material-outlined',
  '@material-symbols/svg-400/rounded': 'material-rounded',
  '@material-symbols/svg-400/sharp': 'material-sharp',
};

const packDir = 'src-tauri/icons-pack';
fs.mkdirSync(packDir, { recursive: true });
const lockMtime = fs.existsSync('bun.lock') ? fs.statSync('bun.lock').mtimeMs : 0;
for (const [rel, name] of Object.entries(ICON_LIBS)) {
  const outFile = path.join(packDir, `${name}.json.gz`);
  if (fs.existsSync(outFile) && fs.statSync(outFile).mtimeMs >= lockMtime) continue;
  const dir = path.join('node_modules', rel);
  const map = {};
  for (const f of fs.readdirSync(dir)) {
    if (f.endsWith('.svg')) map[f] = fs.readFileSync(path.join(dir, f), 'utf8');
  }
  fs.writeFileSync(outFile, zlib.gzipSync(JSON.stringify(map), { level: 6 }));
}

const triple = /host: (\S+)/.exec(execFileSync('rustc', ['-vV'], { encoding: 'utf8' }))[1];
const out = `src-tauri/binaries/pena-server-${triple}${process.platform === 'win32' ? '.exe' : ''}`;
execFileSync(process.execPath, ['build', 'sidecar.mjs', '--compile', '--minify', '--outfile', out], { stdio: 'inherit' });
