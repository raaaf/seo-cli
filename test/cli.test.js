import { describe, it, expect } from 'vitest';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';

const bin = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'seo.js');

function run(args) {
  return execFileSync('node', [bin, ...args], { encoding: 'utf8' });
}

describe('cli-entry', () => {
  it('lists every subcommand in --help and exits 0', () => {
    const out = run(['--help']);
    for (const cmd of ['init', 'run', 'check', 'dashboard', 'submit-sitemap']) {
      expect(out).toContain(cmd);
    }
  });

  it('runs index-history --backfill in the current directory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'seo-cli-'));
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: dir });
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'init');
    const out = execFileSync('node', [bin, 'index-history', '--backfill'], { cwd: dir, encoding: 'utf8' });
    rmSync(dir, { recursive: true, force: true });
    expect(out).toContain('0 row(s) added');
  });

  it('reports the package version', () => {
    expect(run(['--version']).trim()).toBe('0.1.0');
  });
});
