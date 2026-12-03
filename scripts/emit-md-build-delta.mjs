// Temporary build handoff from the pinned Linux CI toolchain.
import { appendFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
const files = ['pokemon-champions-calculator-v3.html','docs/damage-calculator-coverage-matrix.md','docs/power-mechanics-audit.md','docs/power-mechanics-audit.json'];
appendFileSync('.git/info/attributes',files.map(f=>f+' -diff\n').join(''));
const patch = execFileSync('git',['diff','--binary','--',...files],{maxBuffer:16*1024*1024});
const text = gzipSync(patch).toString('base64');
console.log('BEGIN_MD_ARTIFACTS');
for (const line of text.match(/.{1,180}/g) || []) console.log('MDPATCH '+line);
console.log('END_MD_ARTIFACTS');
