// Build the native server (Rust) for this machine, named as Tauri's externalBin wants: binaries/pena-server-<target triple>[.exe]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const triple = /host: (\S+)/.exec(execFileSync('rustc', ['-vV'], { encoding: 'utf8' }))[1];
const exe = process.platform === 'win32' ? '.exe' : '';
execFileSync('cargo', ['build', '--release'], { cwd: 'native/server', stdio: 'inherit' });
fs.mkdirSync('src-tauri/binaries', { recursive: true });
fs.copyFileSync(`native/server/target/release/pena${exe}`, `src-tauri/binaries/pena-server-${triple}${exe}`);
