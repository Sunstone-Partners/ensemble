'use strict';

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

/** A tiny `rig scope` that keeps slices as real files under `root`, enough for the adapter's verbs. */
function fakeRig(root, state = { slices: [], next: {} }) {
  const missions = path.join(root, 'missions');
  const { slices, next } = state; // slices: {mission, name, id, path}; next: slice count per mission
  // `state` is a plain object so a child process (tests/fixtures/openrig-scope/fake-rig.js) can keep it in a file between calls.
  const ok = (extra) => JSON.stringify({ ok: true, ...extra });
  const fm = (p) => {
    const m = fs.readFileSync(path.join(p, 'SPEC.md'), 'utf8').match(/^---\n([\s\S]*?)\n---/);
    return yaml.load(m[1]);
  };
  return function exec(bin, argv) {
    if (bin !== 'rig') throw new Error(`fake rig: called as ${bin}`);
    const args = argv.slice(1).filter((a) => a !== '--json');
    const [tier, verb] = args;
    const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
    const find = (p) => slices.find((s) => s.path === p);
    if (tier === 'mission' && verb === 'ls') return ok({ missions: [] });
    if (tier !== 'slice') throw new Error(`fake rig: ${args.join(' ')}`);
    if (verb === 'create') {
      const [mission, slug] = [args[2], args[3]];
      const n = (next[mission] || 0) + 1;
      next[mission] = n;
      const name = `${String(n).padStart(2, '0')}-${slug}`;
      const dir = path.join(missions, mission, 'slices', name);
      fs.mkdirSync(dir, { recursive: true });
      const id = `OPR.99.0.1.${slices.length + 1}`;
      fs.writeFileSync(path.join(dir, 'SPEC.md'), `---\nid: ${id}\nslice: ${name}\nmission: ${mission}\nstatus: placeholder\nintent: ${JSON.stringify(opt('--intent'))}\n---\n\n# Slice\n\n## Intent\n\n${opt('--intent')}\n\n## Status\n\n- TODO\n`);
      fs.writeFileSync(path.join(dir, 'PROGRESS.md'), '# Progress\n\n## Rail\n\n- [ ] start\n');
      fs.writeFileSync(path.join(dir, 'slice.yaml'), 'schema: openrig.slice/v0alpha1\nkind: slice\nexecution:\n  depends_on: []\n');
      slices.push({ mission, name, id, path: dir });
      return ok({ slice: { mission, name, id, path: dir } });
    }
    if (verb === 'ls') {
      const m = opt('--mission');
      return ok({ slices: slices.filter((s) => !m || s.mission === m).map((s) => ({ ...s, status: fm(s.path).status })) });
    }
    if (verb === 'show') {
      const s = find(args[2]);
      const frontmatter = fm(s.path);
      return ok({ slice: { ...s, status: frontmatter.status, frontmatter, readme: fs.readFileSync(path.join(s.path, 'SPEC.md'), 'utf8') } });
    }
    if (verb === 'progress') {
      const p = path.join(args[2], 'PROGRESS.md');
      let t = fs.readFileSync(p, 'utf8');
      const heading = `## ${opt('--section')}`;
      if (!t.includes(heading)) t += `\n${heading}\n`;
      t += `\n- [ ] ${opt('--add')}\n`;
      fs.writeFileSync(p, t);
      return ok({});
    }
    if (verb === 'set') {
      // Like rig: `--execution-depends-on` replaces the list and needs at least one id; only
      // `--clear-execution-depends-on` empties it; with neither flag the file is left alone.
      const p = path.join(args[2], 'slice.yaml');
      const base = 'schema: openrig.slice/v0alpha1\nkind: slice\nexecution:\n';
      const at = args.indexOf('--execution-depends-on');
      const clear = args.includes('--clear-execution-depends-on');
      const ids = at === -1 ? [] : args.slice(at + 1).filter((a) => !a.startsWith('--'));
      if (at !== -1 && ids.length === 0) throw new Error('fake rig: --execution-depends-on needs at least one dot-ID');
      if (at !== -1 && clear) throw new Error('fake rig: --execution-depends-on and --clear-execution-depends-on conflict');
      if (at !== -1) fs.writeFileSync(p, `${base}  depends_on: [${ids.map((i) => `"${i}"`).join(', ')}]\n`);
      else if (clear) fs.writeFileSync(p, `${base}  depends_on: []\n`);
      return ok({});
    }
    if (verb === 'close') {
      const p = path.join(args[2], 'SPEC.md');
      const reason = opt('--reason');
      const word = reason === 'delivered' ? 'done' : `closed-${reason}`;
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/^status:.*$/m, `status: ${word}`)); // like rig, whatever status the slice had
      return ok({ closed: {} });
    }
    throw new Error(`fake rig: ${args.join(' ')}`);
  };
}

module.exports = { fakeRig };
