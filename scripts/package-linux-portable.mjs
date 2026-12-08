// Preserve original images; create a separate Linux package, never overwrite r3.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const root = process.cwd();
const name = 'Intelligent-VMS-review-20261203-portable-r3-linux';
const source = path.join(root, 'releases/Intelligent-VMS-review-20261203-portable-r3');
const output = path.join(root, 'releases', name);
async function hash(file) {
  const h = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) h.update(chunk);
  return h.digest('hex');
}
if (fs.existsSync(output)) throw new Error('Output exists; preserve it.');
for (const line of fs.readFileSync(path.join(source, 'SHA256SUMS'), 'utf8').trim().split(/\r?\n/)) {
  const [, expected, relative] = /^([a-f0-9]{64})  (.+)$/i.exec(line) || [];
  if (!relative || path.isAbsolute(relative) || relative.split('/').includes('..')) throw new Error('Invalid checksum entry');
  if (await hash(path.join(source, relative)) !== expected.toLowerCase()) throw new Error(`Source checksum failed: ${relative}`);
}
fs.cpSync(source, output, {recursive:true, filter: p => !p.endsWith('.ps1') && path.basename(p) !== 'SHA256SUMS'});
for (const name of fs.readdirSync(path.join(root, 'deployment/portable'))) {
  if (name.endsWith('.sh') || name === 'INSTALL.md') {
    const target = path.join(output, name);
    fs.copyFileSync(path.join(root, 'deployment/portable', name), target);
    if (name.endsWith('.sh')) fs.chmodSync(target, 0o755);
  }
}
console.log(output);
