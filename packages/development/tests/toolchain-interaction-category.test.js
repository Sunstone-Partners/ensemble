'use strict';

/**
 * The `interaction` category and its `openrig-queue` adapter (PR #785 review findings, issue #786).
 *
 *  1. No adapter selected (the shipped default leaves the category unset, so it resolves to `null`):
 *     `run`, `preflight`, `confirm-status` and `confirm-record` return a defined `NO_TRANSPORT`
 *     result, never Node's `ERR_INVALID_ARG_TYPE` from handing `null` to `loadAdapter`.
 *  2. `interaction.status` maps every state `rig queue` reports, and a pending row (null answers).
 *  3. `answered` and `delivered` are booleans.
 *  4. The allowlist permits no mutation beyond posting the question, and lists only what is used.
 *  5. The category contract's header comment agrees with the `required` flag it declares.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const yaml = require('js-yaml');
const { spawnSync } = require('child_process');

const { run, preflight, confirmStatus, confirmRecord } = require('../lib/toolchain-cli');
const { mapOutput } = require('../lib/toolchain/mapping');
const { assertAdapterSelected } = require('../lib/toolchain/resolve-guard');
const { CATEGORIES_WITHOUT_DEFAULT_ADAPTER } = require('../../../scripts/lib/taxonomy-coverage');

const CLI = path.join(__dirname, '..', 'lib', 'toolchain-cli.js');
const ADAPTER_FILE = path.join(__dirname, '..', 'skills', 'adapter-interaction-openrig-queue', 'adapter.yaml');
const CONTRACT_FILE = path.join(__dirname, '..', 'toolchain', 'categories', 'interaction.yaml');
const adapter = yaml.load(fs.readFileSync(ADAPTER_FILE, 'utf8'));
const contract = yaml.load(fs.readFileSync(CONTRACT_FILE, 'utf8'));

// Every state `rig queue list --help` names: active, then history.
const QUEUE_STATES = ['pending', 'in-progress', 'blocked', 'done', 'canceled', 'handed-off', 'failed', 'denied'];

let projectRoot;
let xdg;
beforeEach(() => {
  projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'toolchain-interaction-project-'));
  xdg = fs.mkdtempSync(path.join(os.tmpdir(), 'toolchain-interaction-xdg-'));
});
afterEach(() => {
  fs.rmSync(projectRoot, { recursive: true, force: true });
  fs.rmSync(xdg, { recursive: true, force: true });
});

// Nothing selects an interaction transport: no project or user config, no env, nothing detected.
const noTransportCtx = () => ({ projectRoot, env: { XDG_CONFIG_HOME: xdg }, detect: () => null });

describe('finding 1: no interaction transport selected', () => {
  const expectNoTransport = (result) => {
    expect(result.ok).toBe(false);
    expect(result.error.code).toBe('NO_TRANSPORT');
    expect(result.error.message).toMatch(/interaction: no adapter is selected/);
    expect(result.error.message).not.toMatch(/ERR_INVALID_ARG_TYPE|must be of type string|Received null/);
  };

  test('the shipped default really leaves the category unset (the premise of this suite)', () => {
    const defaults = yaml.load(fs.readFileSync(path.join(__dirname, '..', 'toolchain', 'toolchain.default.yaml'), 'utf8'));
    expect(Object.prototype.hasOwnProperty.call(defaults, 'interaction')).toBe(true);
    expect(defaults.interaction ?? null).toBeNull();
  });

  test('run interaction.ask returns NO_TRANSPORT', async () => {
    expectNoTransport(await run(noTransportCtx(), ['interaction.ask'], {}));
  });

  test('run of a read-only capability, interaction.list-open, returns NO_TRANSPORT too', async () => {
    expectNoTransport(await run(noTransportCtx(), ['interaction.list-open'], {}));
  });

  test('preflight --require interaction.ask returns NO_TRANSPORT', async () => {
    expectNoTransport(await preflight(noTransportCtx(), [], { requires: ['interaction.ask'] }));
  });

  test('confirm-status interaction.ask returns NO_TRANSPORT', () => {
    expectNoTransport(confirmStatus(noTransportCtx(), ['interaction.ask'], {}));
  });

  test('confirm-record interaction.ask returns NO_TRANSPORT', () => {
    expectNoTransport(confirmRecord(noTransportCtx(), ['interaction.ask'], { runId: 'run-interaction-1' }));
  });

  test('the real CLI prints NO_TRANSPORT as JSON for run and preflight, with nothing on stderr from a Node crash', () => {
    const env = { PATH: process.env.PATH, XDG_CONFIG_HOME: xdg };
    for (const argv of [
      ['run', 'interaction.ask', '--json'],
      ['preflight', '--require', 'interaction.ask', '--json']
    ]) {
      const res = spawnSync(process.execPath, [CLI, ...argv], { cwd: projectRoot, env, encoding: 'utf8' });
      const out = JSON.parse(res.stdout);
      expect(out.ok).toBe(false);
      expect(out.error.code).toBe('NO_TRANSPORT');
      expect(res.stderr).not.toMatch(/ERR_INVALID_ARG_TYPE|TypeError/);
      expect(res.status).not.toBe(0);
    }
  });

  test('resolve still reports the category, with a null adapter, instead of failing', () => {
    const res = spawnSync(process.execPath, [CLI, 'resolve', '--json'], {
      cwd: projectRoot,
      env: { PATH: process.env.PATH, XDG_CONFIG_HOME: xdg },
      encoding: 'utf8'
    });
    const out = JSON.parse(res.stdout);
    expect(out.ok).toBe(true);
    expect(out.data.interaction).toEqual({ adapter: null, source: 'default' });
  });

  test('assertAdapterSelected accepts a selected adapter and rejects null and undefined', () => {
    expect(() => assertAdapterSelected('interaction', { value: 'openrig-queue', source: 'project' })).not.toThrow();
    for (const value of [null, undefined]) {
      expect(() => assertAdapterSelected('interaction', { value, source: 'default' })).toThrow(/no adapter is selected/);
    }
  });
});

describe('finding 2: interaction.status maps every state', () => {
  const parse = adapter.capabilities['interaction.status'].parse;
  const row = (state, humanAnswers = null) => JSON.stringify({ qitemId: 'qitem-1', state, humanIntent: 'decision', humanAnswers });

  test.each(QUEUE_STATES)('a %s row is reported, not rejected', (state) => {
    expect(mapOutput(row(state), parse).state).toBe(state);
  });

  test('a closed row and an in-progress row each report their own state and answered false', () => {
    expect(mapOutput(row('done'), parse)).toMatchObject({ state: 'done', answered: false });
    expect(mapOutput(row('in-progress'), parse)).toMatchObject({ state: 'in-progress', answered: false });
  });

  test('a state the map does not know is still refused, not passed through', () => {
    expect(() => mapOutput(row('teleported'), parse)).toThrow(/teleported/);
  });

  test('the map covers every state the queue help lists, no more and no fewer', () => {
    expect(Object.keys(parse.statusMap).sort()).toEqual([...QUEUE_STATES].sort());
  });
});

describe('finding 3: answered and delivered are booleans', () => {
  const status = adapter.capabilities['interaction.status'].parse;
  const ask = adapter.capabilities['interaction.ask'].parse;
  const answers = [{ questionId: 'q1', answer: 'use SAML' }];
  const statusRow = (humanAnswers) => JSON.stringify({ state: 'pending', humanIntent: 'decision', humanAnswers });

  test('answered is true for a row with answers, and answer still carries them', () => {
    const out = mapOutput(statusRow(answers), status);
    expect(out.answered).toBe(true);
    expect(out.answer).toEqual(answers);
    expect(out.humanAnswers).toEqual(answers);
  });

  test.each([
    ['null (nobody has answered)', null],
    ['an empty array', []],
    ['an empty object', {}]
  ])('answered is false for %s', (_label, humanAnswers) => {
    const out = mapOutput(statusRow(humanAnswers), status);
    expect(out.answered).toBe(false);
  });

  test('a row with no humanAnswers key at all is a pending row, not an error', () => {
    const out = mapOutput(JSON.stringify({ state: 'pending', humanIntent: 'decision' }), status);
    expect(out).toMatchObject({ answered: false, answer: null, humanAnswers: null });
  });

  test('delivered is true, a real boolean, once the row has a qitemId', () => {
    const out = mapOutput(
      JSON.stringify({ qitemId: 'qitem-9', destinationSession: 'operator@rig', summary: 's', humanIntent: 'decision' }),
      ask
    );
    expect(out.delivered).toBe(true);
    expect(out.id).toBe('qitem-9');
  });

  test('a response with no qitemId is a failure, never delivered: false', () => {
    expect(() => mapOutput(JSON.stringify({ destinationSession: 'operator@rig', summary: 's', humanIntent: 'decision' }), ask)).toThrow(/qitemId/);
  });

  test('no capability still carries a statusMap entry that was never applied', () => {
    expect(adapter.capabilities['interaction.ask'].parse.statusMap).toBeUndefined();
    expect(Object.keys(status.statusMap)).not.toContain('answered');
  });
});

describe('asBoolean in mapOutput', () => {
  const parse = (extra = {}) => ({ format: 'json', root: '$', map: { v: { path: '$.v', asBoolean: true, ...extra } } });
  test.each([
    [false, false],
    ['', false],
    [[], false],
    [{}, false],
    [0, true],
    ['x', true],
    [[1], true],
    [{ a: 1 }, true],
    [true, true]
  ])('%j -> %s', (raw, expected) => {
    expect(mapOutput(JSON.stringify({ v: raw }), parse()).v).toBe(expected);
  });

  test('null and a missing path use default, else fail closed', () => {
    expect(mapOutput(JSON.stringify({ v: null }), parse({ default: false })).v).toBe(false);
    expect(mapOutput(JSON.stringify({}), parse({ default: false })).v).toBe(false);
    expect(() => mapOutput(JSON.stringify({ v: null }), parse())).toThrow(/null/);
  });
});

describe('finding 4: the allowlist permits only what the adapter uses', () => {
  const argvs = [
    ...Object.values(adapter.capabilities).map((c) => c.run),
    ...adapter.health.map((h) => h.run)
  ];
  const used = (bin) => argvs.filter((argv) => argv[0] === bin);

  test('it does not allow `rig queue update` (closing a row is the operator\'s act)', () => {
    const subs = adapter.allowlist.filter((e) => e.bin === 'rig').flatMap((e) => e.sub);
    expect(subs).not.toContain('queue update');
    expect(subs.filter((s) => /^queue (update|claim|close|handoff|cancel|delete)/.test(s))).toEqual([]);
  });

  test('no capability runs it either', () => {
    expect(argvs.filter((argv) => argv.includes('update'))).toEqual([]);
  });

  test('every allowlisted binary and subcommand is used by a capability or a health check', () => {
    for (const entry of adapter.allowlist) {
      expect(used(entry.bin).length).toBeGreaterThan(0);
      for (const sub of entry.sub) {
        const words = sub.split(' ');
        const hit = used(entry.bin).some((argv) => words.every((w, i) => argv[1 + i] === w));
        expect({ bin: entry.bin, sub, used: hit }).toEqual({ bin: entry.bin, sub, used: true });
      }
    }
  });

  test('`cat` is neither a declared binary nor allowlisted', () => {
    expect(adapter.binaries).not.toContain('cat');
    expect(adapter.allowlist.map((e) => e.bin)).not.toContain('cat');
    expect(adapter.binaries).toEqual(['rig']);
  });

  test('every capability and health command runs a declared binary', () => {
    for (const argv of argvs) expect(adapter.binaries).toContain(argv[0]);
  });
});

describe('finding 5: the contract header agrees with the required flags', () => {
  const text = fs.readFileSync(CONTRACT_FILE, 'utf8');

  test('interaction.ask is required, and the header no longer says otherwise', () => {
    expect(contract.capabilities['interaction.ask'].required).toBe(true);
    expect(text).not.toMatch(/`ask` is required:\s*false/);
    expect(text).toMatch(/`ask` is `required: true`/);
  });

  test('the status and list-open capabilities stay optional', () => {
    expect(contract.capabilities['interaction.status'].required).toBe(false);
    expect(contract.capabilities['interaction.list-open'].required).toBe(false);
  });

  test('the generated contract page and the adapter SKILL.md say the same', () => {
    const page = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'docs', 'toolchain', 'contracts', 'interaction.md'), 'utf8');
    expect(page).toMatch(/\| `interaction\.ask` \| required \|/);
    const skill = fs.readFileSync(path.join(__dirname, '..', 'skills', 'adapter-interaction-openrig-queue', 'SKILL.md'), 'utf8');
    expect(skill).toMatch(/NO_TRANSPORT/);
    expect(skill).not.toMatch(/required:\s*false/);
  });
});

describe('round 3: the category count, and the review notes that cost nothing to fix', () => {
  const ROOT = path.join(__dirname, '..', '..', '..');
  const categoryFiles = fs.readdirSync(path.join(__dirname, '..', 'toolchain', 'categories')).filter((n) => n.endsWith('.yaml'));
  const COUNT = categoryFiles.length;
  const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

  test('there are 16 categories, and the schema enum lists exactly those', () => {
    const schema = JSON.parse(read('packages/development/toolchain/schemas/category-contract-schema.json'));
    expect(COUNT).toBe(16);
    expect([...schema.properties.category.enum].sort()).toEqual(categoryFiles.map((n) => n.replace(/\.yaml$/, '')).sort());
  });

  test('every category contract validates against the category contract schema', () => {
    const Ajv = require('ajv');
    const validate = new Ajv({ strict: false, allErrors: true }).compile(JSON.parse(read('packages/development/toolchain/schemas/category-contract-schema.json')));
    for (const name of categoryFiles) {
      const ok = validate(yaml.load(read('packages/development/toolchain/categories', name)));
      expect({ name, errors: ok ? [] : validate.errors }).toEqual({ name, errors: [] });
    }
  });

  test('no source states a different number of categories than exist', () => {
    const files = [
      'packages/development/toolchain/schemas/adapter-manifest-schema.json',
      'packages/development/toolchain/schemas/category-contract-schema.json',
      'packages/development/lib/toolchain/contracts.js',
      'packages/development/lib/toolchain/detect.js',
      'packages/development/lib/toolchain/resolve.js',
      'packages/development/toolchain/categories/workflow.yaml',
      'packages/development/tests/toolchain-cli.test.js',
      'scripts/tests/taxonomy-coverage.test.js',
      'scripts/tests/toolchain-detect.test.js',
      'scripts/tests/toolchain-contracts.test.js',
      'scripts/tests/toolchain-runtime-parity.test.js',
      'scripts/tests/fixtures/toolchain/runtime-parity-fixture/.ensemble/toolchain.yaml',
      'docs/guides/adapter-authoring.md'
    ];
    const stale = [];
    for (const file of files) {
      for (const m of read(file).matchAll(/\b(\d+)(?: toolchain| tool| taxonomy)?[ -]categor(?:y|ies)\b|\ball (\d+)\)/g)) {
        const n = Number(m[1] || m[2]);
        if (n >= 13 && n !== COUNT) stale.push(`${file}: ${m[0]}`);
      }
    }
    expect(stale).toEqual([]);
  });

  test('the generated copies carry the same count as their sources', () => {
    for (const dir of ['packages/pi/vendor', 'packages/codex/.codex/skills/vendor', 'packages/skills/ensemble/packages/development']) {
      expect(read(dir, 'toolchain/schemas/category-contract-schema.json')).toContain(`one of the ${COUNT} tool categories`);
      expect(read(dir, 'toolchain/schemas/adapter-manifest-schema.json')).toContain(`more of the ${COUNT} toolchain categories`);
      expect(read(dir, 'lib/toolchain/contracts.js')).toContain(`one of the ${COUNT} tool categories`);
    }
  });

  test('interaction.list-open promises no filter and no sort the adapter does not apply', () => {
    const cap = contract.capabilities['interaction.list-open'];
    expect(cap.inputs).toEqual(['filter']);
    expect(cap.description).not.toMatch(/newest/i);
    // The declared input is really used: it selects the queue state listed.
    expect(adapter.capabilities['interaction.list-open'].run).toEqual(['rig', 'queue', 'list', '--state', '${filter}', '--json']);
  });

  test('adapter.yaml has no stale "no shipped adapter" comment and no unused env name', () => {
    expect(fs.readFileSync(ADAPTER_FILE, 'utf8')).not.toMatch(/no shipped adapter/);
    expect(adapter.env).toEqual(['OPENRIG_SESSION_NAME']);
  });

  test('resolve and explain print "(none selected)" in text, and null in JSON', () => {
    const env = { PATH: process.env.PATH, XDG_CONFIG_HOME: xdg };
    for (const sub of ['resolve', 'explain']) {
      const text = spawnSync(process.execPath, [CLI, sub], { cwd: projectRoot, env, encoding: 'utf8' }).stdout;
      const line = text.split('\n').find((l) => l.startsWith('interaction'));
      expect(line).toMatch(/^interaction\s+\(none selected\)\s+default$/);
      expect(text).not.toMatch(/\bnull\b/);
      const json = JSON.parse(spawnSync(process.execPath, [CLI, sub, '--json'], { cwd: projectRoot, env, encoding: 'utf8' }).stdout);
      expect(json.data.interaction.adapter).toBeNull();
    }
  });

  test('the one category allowed a null default is a named constant', () => {
    expect([...CATEGORIES_WITHOUT_DEFAULT_ADAPTER]).toEqual(['interaction']);
  });
});
