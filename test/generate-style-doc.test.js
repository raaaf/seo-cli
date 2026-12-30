import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

vi.mock('../src/lib/claude.js', () => ({ complete: async () => 'Generated guide' }));
vi.mock('../src/lib/site-fetch.js', () => ({ fetchPages: async () => [] }));

const { generateStyleDoc } = await import('../src/lib/generate-style-doc.js');

describe('generateStyleDoc', () => {
  it('leaves an existing style document as it is', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'seo-style-'));
    writeFileSync(join(dir, 'style.md'), 'Written by hand');

    await generateStyleDoc('https://example.test', 'style.md', dir);

    expect(readFileSync(join(dir, 'style.md'), 'utf8')).toBe('Written by hand');
    rmSync(dir, { recursive: true, force: true });
  });
});
