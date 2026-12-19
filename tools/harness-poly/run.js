'use strict';
// Usage: node tools/harness-poly/run.js [45|22|both] [case,case...]   (POLY_NOSIMD=1 forces the non-SIMD WASM)
// Cases are <song>/<voices|bleed12|bleed6|tracks> from tools/poly-synth.py output in POLY_TEST_DATA.
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..', '..');
const bins = {
  45: path.join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
  22: path.join(root, 'node_modules/electron22/dist/Electron.app/Contents/MacOS/Electron'),
};
const which = process.argv[2] || 'both';
const cases = process.argv[3] || 'duo-sun/bleed6,trio-waltz/voices,duo-sun/tracks,single/sun-sing';
const nodeDir = process.env.POLY_NODE_SCORES || '';
const data = process.env.POLY_TEST_DATA || '/private/tmp/claude-501/s/828168262713/scratchpad/poly/data';
const mono = process.env.MONO_TEST_DATA || '/private/tmp/claude-501/s/828168262713/scratchpad/transcribe-test';
const outDir = path.join(__dirname, 'reports');
fs.mkdirSync(outDir, { recursive: true });

for (const v of which === 'both' ? ['45', '22'] : [which]) {
  const out = path.join(outDir, `electron${v}${process.env.POLY_NOSIMD ? '-nosimd' : ''}.json`);
  fs.rmSync(out, { force: true });
  const r = spawnSync(bins[v], [__dirname, `--data=${data}`, `--mono=${mono}`, `--cases=${cases}`, `--out=${out}`].concat(process.env.POLY_NOSIMD ? ['--nosimd=1'] : []), { encoding: 'utf8', timeout: 900000 });
  const rep = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : { errors: [`no report (exit ${r.status}) ${(r.stderr || '').slice(-2000)}`] };
  console.log(`\n=== Electron ${rep.electron || v} / Chrome ${rep.chrome || '?'}  SIMD ${rep.simd}  file:// worker: ${rep.fileWorker}`);
  for (const x of rep.results || []) {
    const nf = nodeDir && path.join(nodeDir, `${x.name.replace(/\//g, '_')}.score.json`);
    const strip = (sc) => JSON.stringify(Object.assign({}, sc, { report: null }));
    const node = nf && fs.existsSync(nf) ? (strip(JSON.parse(fs.readFileSync(nf, 'utf8'))) === strip(x.score) ? 'same as Node' : 'DIFFERS from Node') : '';
    console.log(`${x.name.padEnd(20)} ${x.mode.padEnd(8)} ${String(x.ms).padStart(6)} ms  ${x.durationSec}s audio  ${x.secPerMin} s/min  parts ${x.parts} notes ${x.notes.join('/')} bpm ${x.bpm} key ${x.keyPc} ${x.time} conf ${x.confidence} progress ${x.progressMonotonic ? 'monotonic' : 'NOT monotonic'} end ${x.progressEnd} ${x.sameAsWorker === null ? '' : x.sameAsWorker ? 'same as worker' : 'DIFFERS from worker'} ${node}`);
  }
  console.log('blob fallback:', JSON.stringify(rep.blobFallback));
  console.log('abort after 300 ms:', JSON.stringify(rep.abort), ' pre-aborted:', rep.preAborted);
  if (rep.errors && rep.errors.length) console.log('ERRORS', rep.errors);
  if (rep.nonLocalRequests && rep.nonLocalRequests.length) console.log('NON-LOCAL REQUESTS', rep.nonLocalRequests);
}
