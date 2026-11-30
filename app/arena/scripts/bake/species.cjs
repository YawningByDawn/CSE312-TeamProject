// Prints each species the server has and its radius in world px, as JSON: species.go's kind("Name", tier, ...) and
// tierR. The creature bake's job reads it as SPECIES (bake.cjs creatures): the job's copy holds app/arena alone.
const fs = require('node:fs');
const path = require('node:path');

const go = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'websocket', 'species.go'), 'utf8');
const radii = JSON.parse(`[${go.match(/var tierR = \[\]float64\{([^}]*)\}/)[1]}]`);
const out = {};
for (const m of go.matchAll(/kind\("([^"]+)", (\d+),/g)) out[m[1]] = radii[Number(m[2])];
if (Object.keys(out).length < 10) throw new Error('species.go: found too few species');
process.stdout.write(JSON.stringify(out));
