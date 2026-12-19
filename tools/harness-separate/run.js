'use strict';
// Usage: node tools/harness-separate/run.js [45|22|both] [test,test...] [--app-root=<dir or .asar>]
// Test data (not shipped) is read from SEP_TEST_DATA, default /private/tmp/claude-501/s/828168262713/scratchpad/sep-test.
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..', '..');
const bins = {
  45: path.join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
  22: path.join(root, 'node_modules/electron22/dist/Electron.app/Contents/MacOS/Electron'),
};
const which = process.argv[2] || 'both';
const groups = (process.argv[3] || 'shapes,boundary,diff,diffscan|musdb|musdb48|speed180|speed180-48k|mem240|mem300-48k|cancel').split('|');
const extra = process.argv.slice(4);
const data = process.env.SEP_TEST_DATA || '/private/tmp/claude-501/s/828168262713/scratchpad/sep-test';
const outDir = path.join(__dirname, 'reports');
fs.mkdirSync(outDir, { recursive: true });

const all = {};
for (const v of which === 'both' ? ['45', '22'] : [which]) {
  all[v] = {};
  for (const g of groups) {
    const out = path.join(outDir, `electron${v}-${g.replace(/,/g, '+')}.json`);
    fs.rmSync(out, { force: true });
    const t = Date.now();
    const r = spawnSync(bins[v], [__dirname, `--test=${g}`, `--data=${data}`, `--out=${out}`, ...extra], { encoding: 'utf8', timeout: 1200000 });
    const rep = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : { error: `no report (exit ${r.status}) ${(r.stderr || '').slice(-2000)}` };
    console.log(`\n=== Electron ${v} [${g}] ${((Date.now() - t) / 1000).toFixed(1)} s ${rep.electron || ''} ${rep.chrome || ''}`);
    if (rep.error) console.log('ERROR', rep.error);
    if (rep.nonLocalRequests && rep.nonLocalRequests.length) console.log('NON-LOCAL REQUESTS', rep.nonLocalRequests);
    for (const [k, x] of Object.entries(rep.results || {})) {
      const brief = Object.assign({}, x);
      delete brief.rows;
      console.log(k, JSON.stringify(brief));
    }
    Object.assign(all[v], rep.results || {}, rep.error ? { [`error:${g}`]: rep.error } : {});
  }
}
fs.writeFileSync(path.join(outDir, `summary-${which}.json`), JSON.stringify(all, null, 2));
