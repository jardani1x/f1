// Locate Blender and run a pipeline script headless: node tools/blender/run.mjs build_assets.py
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

function findBlender() {
  if (process.env.BLENDER && existsSync(process.env.BLENDER)) return process.env.BLENDER;
  const roots = ['C:/Program Files/Blender Foundation', '/Applications/Blender.app/Contents/MacOS'];
  for (const r of roots) {
    if (!existsSync(r)) continue;
    if (existsSync(join(r, 'Blender'))) return join(r, 'Blender');
    const vers = readdirSync(r).filter(d => /^Blender/.test(d)).sort().reverse();
    for (const v of vers) { const exe = join(r, v, 'blender.exe'); if (existsSync(exe)) return exe; }
  }
  return 'blender';
}
const script = process.argv[2] || 'build_assets.py';
const blender = findBlender();
console.log('blender:', blender);
const res = spawnSync(blender, ['-b', '--factory-startup', '-P', resolve('tools/blender', script), '--', resolve('.')], { encoding: 'utf8' });
const out = (res.stdout || '') + (res.stderr || '');
for (const line of out.split(/\r?\n/)) if (/exported|DONE|Error|Traceback|line \d+/.test(line)) console.log(line);
process.exit(res.status ?? 1);
