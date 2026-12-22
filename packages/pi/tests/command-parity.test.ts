/**
 * Parity model: claudeCommandSet() / piPromptSet() / checkParity().
 * Fixture trees pair every exclusion with a control so a filter that drops
 * everything (or nothing) fails.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { claudeCommandSet, piPromptSet, checkParity } from '../src/command-parity';

function cmdYaml(name: string, visibility = ''): string {
  return [
    'metadata:',
    `  name: "ensemble:${name}"`,
    ...(visibility ? [`  visibility: ${visibility}`] : []),
    '',
  ].join('\n');
}

describe('command parity model', () => {
  let root: string;
  const put = (rel: string, content = 'x'): void => {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, content, 'utf-8');
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-parity-'));
    put('packages/dev/commands/alpha.yaml', cmdYaml('alpha'));
    put('packages/dev/commands/beta.yaml', cmdYaml('beta'));
    put('packages/dev/commands/secret.yaml', cmdYaml('secret', 'hidden'));
    put('packages/assessment/commands/assess.yaml', cmdYaml('assess'));
    // mirror packages must never contribute
    put('packages/full/commands/mirrored.yaml', cmdYaml('mirrored'));
    put('packages/pi/commands/own.yaml', cmdYaml('own'));
    put('packages/pi/prompts/ensemble-alpha.md');
    put('packages/pi/prompts/ensemble-beta.md');
    put('packages/pi/prompts/_hidden/ensemble-secret.md');
    put('packages/assessment/prompts/ensemble-assess.md');
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('claudeCommandSet returns non-hidden commands, none from mirror packages', () => {
    expect(claudeCommandSet(root)).toEqual(['alpha', 'assess', 'beta']);
  });

  it('piPromptSet includes self-contained package prompts and excludes _hidden', () => {
    expect(piPromptSet(root)).toEqual(['alpha', 'assess', 'beta']);
  });

  it('parity holds and a hidden command is not reported missing', () => {
    expect(checkParity(root)).toEqual({ missingInPi: [], extraInPi: [] });
  });

  it('reports a missing Pi prompt by command name', () => {
    fs.rmSync(path.join(root, 'packages/pi/prompts/ensemble-beta.md'));
    expect(checkParity(root).missingInPi).toEqual(['beta']);
  });

  it('reports a missing self-contained prompt (assess)', () => {
    fs.rmSync(path.join(root, 'packages/assessment/prompts/ensemble-assess.md'));
    expect(checkParity(root).missingInPi).toEqual(['assess']);
  });

  it('reports a Pi prompt with no Claude command, and a hidden prompt exposed in the list', () => {
    put('packages/pi/prompts/ensemble-secret.md');
    put('packages/pi/prompts/ensemble-ghost.md');
    expect(checkParity(root).extraInPi).toEqual(['ghost', 'secret']);
  });

  it('real repo: every Claude command has a Pi prompt', () => {
    const repo = path.resolve(__dirname, '..', '..', '..');
    expect(checkParity(repo)).toEqual({ missingInPi: [], extraInPi: [] });
    expect(piPromptSet(repo)).toContain('assess');
  });
});
