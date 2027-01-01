#!/usr/bin/env node
'use strict';

/**
 * A stand-in `rig scope` for tests that run several processes against one workspace (the end-to-end proof with no
 * .beads and no br or bv). State is files under the root given as the first argument, so every process sees the
 * same missions and slices. The shape of every answer is checked against JSON recorded from rig 0.8.5
 * (`openrig-adapter.test.js`, "the fake rig ... shape"); the verbs are only the ones the openrig adapter calls.
 *
 *   node fake-rig.js <root> scope [--workspace X] <mission|slice> <verb> ... [--json]
 */

const fs = require('fs');
const path = require('path');

// The adapter invokes `rig scope ...` with no root positional; the real rig reads OPENRIG_WORK_ROOT
// from the environment. Accept an explicit first positional too, so direct invocations still work.
const positional = process.argv.slice(2);
const explicitRoot = positional[0] && !positional[0].startsWith('--') && positional[0] !== 'scope' ? positional[0] : undefined;
const root = explicitRoot || process.env.OPENRIG_WORK_ROOT;
const rest = explicitRoot ? positional.slice(1) : positional;
const args = rest.filter((a) => a !== '--json');
const ok = (extra) => process.stdout.write(`${JSON.stringify({ ok: true, ...extra })}\n`);
const bad = (message) => {
  process.stdout.write(`${JSON.stringify({ ok: false, error: { fact: message, consequence: 'Command did not run.' } })}\n`);
  process.exit(1);
};

const missionsDir = path.join(root, 'missions');
const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const missionNames = () => (fs.existsSync(missionsDir) ? fs.readdirSync(missionsDir).sort() : []);
const missionIndex = (name) => (JSON.parse(fs.readFileSync(path.join(missionsDir, name, 'mission.json'), 'utf8')).n);

// A bare scalar is read the way YAML reads it: `null`/`~` are null, `true`/`false` are booleans, a numeric scalar is a
// number, and `[]` is an empty list. A quoted scalar is JSON, so its type is exactly what was written.
function readScalar(text) {
  // A quoted scalar or a flow collection is JSON: its type is exactly what was written.
  if (text.startsWith('"') || text.startsWith('[') || text.startsWith('{')) return JSON.parse(text);
  if (text === '[]') return [];
  if (text === 'null' || text === '~' || text === '') return null;
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  return text;
}

function readFrontmatter(dir) {
  const m = fs.readFileSync(path.join(dir, 'SPEC.md'), 'utf8').match(/^---\n([\s\S]*?)\n---/);
  const out = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (kv) out[kv[1]] = readScalar(kv[2]);
  }
  return out;
}

function allSlices(only) {
  const out = [];
  for (const mission of missionNames()) {
    if (only && mission !== only) continue;
    for (const place of ['slices', path.join('slices', 'closed')]) {
      const base = path.join(missionsDir, mission, place);
      if (!fs.existsSync(base)) continue;
      for (const name of fs.readdirSync(base).sort()) {
        const dir = path.join(base, name);
        if (!fs.existsSync(path.join(dir, 'SPEC.md'))) continue;
        const fm = readFrontmatter(dir);
        out.push({ mission, name, nn: Number(name.slice(0, 2)), slug: name.slice(3), id: fm.id, status: fm.status, path: dir });
      }
    }
  }
  return out;
}

const [tier, verb] = args.filter((a) => a !== 'scope' && a !== '--workspace' && a !== opt('--workspace'));
const pos = args.filter((a) => !a.startsWith('--') && a !== 'scope' && a !== opt('--workspace') && ![
  opt('--title'), opt('--intent'), opt('--state'), opt('--mission'), opt('--reason'), opt('--note'), opt('--add'), opt('--section'),
].includes(a));
// pos = [tier, verb, ...operands]

if (tier === 'mission' && verb === 'ls') {
  ok({ missions: missionNames().map((name) => ({ name, id: `OPR.99.0.${missionIndex(name)}` })) });
} else if (tier === 'mission' && verb === 'create') {
  const name = pos[2];
  if (missionNames().includes(name)) bad(`Mission "${name}" already exists`);
  fs.mkdirSync(path.join(missionsDir, name, 'slices'), { recursive: true });
  fs.writeFileSync(path.join(missionsDir, name, 'mission.json'), JSON.stringify({ n: missionNames().length }));
  ok({ mission: { name } });
} else if (tier === 'slice' && verb === 'create') {
  const [mission, slug] = [pos[2], pos[3]];
  if (!missionNames().includes(mission)) bad(`Mission "${mission}" not found under ${missionsDir}.`);
  const n = allSlices(mission).length + 1;
  const name = `${String(n).padStart(2, '0')}-${slug}`;
  const dir = path.join(missionsDir, mission, 'slices', name);
  const id = `OPR.99.0.${missionIndex(mission)}.${n}`;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SPEC.md'), `---\nid: ${id}\nslice: ${name}\nmission: ${mission}\nstatus: placeholder\nstage: wip\nintent: ${JSON.stringify(opt('--intent'))}\ndepends_on: []\n---\n\n# Slice\n\n## Intent\n\n${opt('--intent')}\n\n## Status\n\n- TODO\n`);
  fs.writeFileSync(path.join(dir, 'PROGRESS.md'), '# Progress\n\n## Rail\n\n- [ ] start\n');
  fs.writeFileSync(path.join(dir, 'slice.yaml'), 'schema: openrig.slice/v0alpha1\nkind: slice\nexecution:\n  depends_on: []\n');
  ok({ slice: { mission, name, id, path: dir } });
} else if (tier === 'slice' && verb === 'ls') {
  const state = opt('--state');
  ok({ count: allSlices(opt('--mission')).length, slices: allSlices(opt('--mission')).filter((s) => state === 'all' || !/^(done|closed)/.test(s.status)) });
} else if (tier === 'slice' && verb === 'show') {
  const dir = pos[2];
  if (!fs.existsSync(path.join(dir, 'SPEC.md'))) bad(`No slice at ${dir}`);
  const frontmatter = readFrontmatter(dir);
  ok({ slice: { mission: frontmatter.mission, name: frontmatter.slice, id: frontmatter.id, status: frontmatter.status, path: dir, frontmatter, readme: fs.readFileSync(path.join(dir, 'SPEC.md'), 'utf8') } });
} else if (tier === 'slice' && verb === 'progress') {
  const file = path.join(pos[2], 'PROGRESS.md');
  let text = fs.readFileSync(file, 'utf8');
  const heading = `## ${opt('--section')}`;
  if (!text.includes(heading)) text += `\n${heading}\n`;
  fs.writeFileSync(file, `${text}\n- [ ] ${opt('--add')}\n`);
  ok({});
} else if (tier === 'slice' && verb === 'set') {
  const file = path.join(pos[2], 'slice.yaml');
  const base = 'schema: openrig.slice/v0alpha1\nkind: slice\nexecution:\n';
  const at = args.indexOf('--execution-depends-on');
  if (at !== -1) {
    const ids = args.slice(at + 1).filter((a) => !a.startsWith('--'));
    if (ids.length === 0) bad('--execution-depends-on needs at least one dot-ID');
    fs.writeFileSync(file, `${base}  depends_on: [${ids.map((i) => `"${i}"`).join(', ')}]\n`);
  } else if (args.includes('--clear-execution-depends-on')) {
    fs.writeFileSync(file, `${base}  depends_on: []\n`);
  }
  ok({});
} else if (tier === 'slice' && verb === 'close') {
  const file = path.join(pos[2], 'SPEC.md');
  const reason = opt('--reason');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^status: .*$/m, `status: ${reason === 'delivered' ? 'done' : `closed-${reason}`}`));
  ok({ closed: {} });
} else {
  bad(`fake rig: unsupported ${args.join(' ')}`);
}
