import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { createHash } from 'crypto';

const git = {
  getRef: vi.fn(), getCommit: vi.fn(), getTree: vi.fn(), createBlob: vi.fn(),
  createTree: vi.fn(), createCommit: vi.fn(), updateRef: vi.fn(),
};
const repos = { get: vi.fn() };
vi.mock('@octokit/rest', () => ({
  Octokit: class { constructor() { this.git = git; this.repos = repos; } },
}));

process.env.GITHUB_TOKEN = 'test-token';
const { commitState, gitBlobSha } = await import('../src/lib/state.js');

let dir;
function write(path, content) {
  mkdirSync(join(dir, 'seo'), { recursive: true });
  writeFileSync(join(dir, path), content);
}
function remoteTree(entries) {
  git.getTree.mockResolvedValue({ data: { tree: Object.entries(entries).map(([path, sha]) => ({ path, type: 'blob', sha })) } });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seo-state-'));
  for (const fn of Object.values(git)) fn.mockReset();
  git.getRef.mockResolvedValue({ data: { object: { sha: 'head' } } });
  git.getCommit.mockResolvedValue({ data: { tree: { sha: 'tree' } } });
  git.createBlob.mockResolvedValue({ data: { sha: 'blob' } });
  git.createTree.mockResolvedValue({ data: { sha: 'new-tree' } });
  git.createCommit.mockResolvedValue({ data: { sha: 'commit' } });
  git.updateRef.mockResolvedValue({ data: {} });
  repos.get.mockReset();
  repos.get.mockResolvedValue({ data: { default_branch: 'main' } });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('state: gitBlobSha', () => {
  it('matches git hash-object for known content', () => {
    // printf 'hello\n' | git hash-object --stdin
    expect(gitBlobSha('hello\n')).toBe('ce013625030ba8dba906f756967f9e9ca394464a');
  });

  it('hashes the UTF-8 byte length, not the character count', () => {
    // "blob 3\0" + "ä\n" (ä is 2 bytes)
    expect(gitBlobSha('ä\n')).toBe(createHash('sha1').update(Buffer.concat([Buffer.from('blob 3\0'), Buffer.from('ä\n')])).digest('hex'));
  });
});

describe('state: commitState', () => {
  it('compares against and commits to the default branch when it is not main', async () => {
    // raaaf/sprachverliebt defaults to master; a hard-coded main made every state commit 404.
    repos.get.mockResolvedValue({ data: { default_branch: 'master' } });
    write('seo/alerts.json', '{"open":[]}\n');
    remoteTree({});
    expect(await commitState({ cwd: dir, repo: 'o/master-repo', reason: 'watch' })).toEqual(['seo/alerts.json']);
    expect(git.getRef).toHaveBeenCalledWith(expect.objectContaining({ ref: 'heads/master' }));
    expect(git.updateRef).toHaveBeenCalledWith(expect.objectContaining({ ref: 'heads/master' }));
    expect(git.getRef).not.toHaveBeenCalledWith(expect.objectContaining({ ref: 'heads/main' }));
  });

  it('makes no commit when every state file matches main', async () => {
    write('seo/keywords.json', '{}\n');
    remoteTree({ 'seo/keywords.json': gitBlobSha('{}\n') });
    expect(await commitState({ cwd: dir, repo: 'o/r', reason: 'x' })).toEqual([]);
    expect(git.createCommit).not.toHaveBeenCalled();
    expect(git.updateRef).not.toHaveBeenCalled();
  });

  it('commits only the files that differ, with a [skip ci] message', async () => {
    write('seo/keywords.json', '{"a":1}\n');
    write('seo/budget.json', '{}\n');
    remoteTree({ 'seo/keywords.json': gitBlobSha('{}\n'), 'seo/budget.json': gitBlobSha('{}\n') });

    const committed = await commitState({ cwd: dir, repo: 'o/r', reason: 'run' });

    expect(committed).toEqual(['seo/keywords.json']);
    expect(git.createBlob).toHaveBeenCalledTimes(1);
    expect(git.createCommit).toHaveBeenCalledWith(expect.objectContaining({ message: 'seo: state (run) [skip ci]' }));
    expect(git.updateRef).toHaveBeenCalledWith(expect.objectContaining({ ref: 'heads/main', force: false }));
  });

  it('commits a state file that does not exist on main yet', async () => {
    write('seo/budget.json', '{}\n');
    remoteTree({});
    expect(await commitState({ cwd: dir, repo: 'o/r', reason: 'run' })).toEqual(['seo/budget.json']);
  });

  it('treats the change ledger as state', async () => {
    write('seo/changes.json', '{"entries":[]}\n');
    remoteTree({});
    expect(await commitState({ cwd: dir, repo: 'o/r', reason: 'run' })).toEqual(['seo/changes.json']);
  });

  it('treats the SERP signal cache as state', async () => {
    mkdirSync(join(dir, 'seo', 'signals'), { recursive: true });
    writeFileSync(join(dir, 'seo/signals/serp.json'), '{"version":1,"entries":{}}\n');
    remoteTree({});
    expect(await commitState({ cwd: dir, repo: 'o/r', reason: 'run' })).toEqual(['seo/signals/serp.json']);
  });

  it('treats the Bing signal cache as state', async () => {
    mkdirSync(join(dir, 'seo', 'signals'), { recursive: true });
    writeFileSync(join(dir, 'seo/signals/bing.json'), '{"version":1,"entries":{}}\n');
    remoteTree({});
    expect(await commitState({ cwd: dir, repo: 'o/r', reason: 'run' })).toEqual(['seo/signals/bing.json']);
  });

  it('treats the index history as state', async () => {
    write('seo/index-history.jsonl', '{"date":"2026-11-30"}\n');
    remoteTree({});
    expect(await commitState({ cwd: dir, repo: 'o/r', reason: 'run' })).toEqual(['seo/index-history.jsonl']);
    expect(await commitState({ cwd: dir, repo: 'o/r', reason: 'watch', files: ['seo/alerts.json'] })).toEqual([]);
  });

  it('treats the page history as state', async () => {
    write('seo/page-history.jsonl', '{"week":"2026-11-22"}\n');
    remoteTree({});
    expect(await commitState({ cwd: dir, repo: 'o/r', reason: 'run' })).toEqual(['seo/page-history.jsonl']);
  });

  it('limits the candidates to `files` when given, and treats the run log and alerts as state', async () => {
    write('seo/keywords.json', '{"a":1}\n');
    write('seo/alerts.json', '{}\n');
    write('seo/runs.jsonl', '{}\n');
    remoteTree({});

    expect(await commitState({ cwd: dir, repo: 'o/r', reason: 'watch', files: ['seo/alerts.json'] })).toEqual(['seo/alerts.json']);
    expect((await commitState({ cwd: dir, repo: 'o/r', reason: 'run' })).sort()).toEqual(['seo/alerts.json', 'seo/keywords.json', 'seo/runs.jsonl']);
  });

  it('deletes retired state files still on the default branch in a full commit', async () => {
    write('seo/budget.json', '{}\n');
    remoteTree({ 'seo/budget.json': gitBlobSha('{}\n'), 'seo/sitemap-pending.json': 'abc' });

    const committed = await commitState({ cwd: dir, repo: 'o/r', reason: 'run' });

    expect(committed).toEqual(['seo/sitemap-pending.json']);
    expect(git.createTree).toHaveBeenCalledWith(expect.objectContaining({
      tree: [expect.objectContaining({ path: 'seo/sitemap-pending.json', sha: null })],
    }));
    expect(git.updateRef).toHaveBeenCalledTimes(1);
  });

  it('adds no delete when the retired file is absent remotely, and makes no commit when nothing else changed', async () => {
    write('seo/budget.json', '{}\n');
    remoteTree({ 'seo/budget.json': gitBlobSha('{}\n') });
    expect(await commitState({ cwd: dir, repo: 'o/r', reason: 'run' })).toEqual([]);
    expect(git.createCommit).not.toHaveBeenCalled();

    write('seo/budget.json', '{"a":1}\n');
    expect(await commitState({ cwd: dir, repo: 'o/r', reason: 'run' })).toEqual(['seo/budget.json']);
  });

  it('never deletes retired files in a `files` subset commit', async () => {
    write('seo/alerts.json', '{}\n');
    remoteTree({ 'seo/sitemap-pending.json': 'abc' });
    expect(await commitState({ cwd: dir, repo: 'o/r', reason: 'watch', files: ['seo/alerts.json'] })).toEqual(['seo/alerts.json']);
    expect(git.createTree.mock.calls[0][0].tree.map(t => t.path)).toEqual(['seo/alerts.json']);
  });
});
