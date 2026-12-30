import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import * as yaml from 'js-yaml';

// Only the boundaries: the terminal prompt and the two model-backed site analyses.
const prompt = vi.fn();
vi.mock('inquirer', () => ({ default: { prompt: (...a) => prompt(...a) } }));
vi.mock('../src/lib/analyze-site.js', () => ({
  analyzeSite: async () => ({ topic: 'New topic from the analysis', clusters: ['new'], primary_cta: 'book_demo', locale: 'de' }),
}));
const generateStyleDoc = vi.fn(async () => null);
vi.mock('../src/lib/generate-style-doc.js', () => ({ generateStyleDoc: (...a) => generateStyleDoc(...a) }));

const { initCommand } = await import('../src/commands/init.js');

let dir, cwd;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seo-init-'));
  cwd = process.cwd();
  process.chdir(dir);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  // Every question is answered with its own default, as pressing enter does.
  prompt.mockImplementation(async (questions) => Object.fromEntries(questions.map((q) => {
    if (q.type !== 'list') return [q.name, q.default];
    const values = q.choices.map(c => c.value); // select matches its default by identity
    return [q.name, values.includes(q.default) ? q.default : values[0]];
  })));
});
afterEach(() => {
  vi.restoreAllMocks();
  process.chdir(cwd);
  rmSync(dir, { recursive: true, force: true });
});

describe('seo init on an existing project', () => {
  it('keeps every value of the existing config', async () => {
    const existing = {
      project: 'events', repo: 'o/site', gsc_property: 'https://example.test/', base_url: 'https://www.example.test',
      site_name: 'Events', landing_path: 'resources/landing/en/', locale: 'en', counterpart_locale: 'de',
      weekly_cap: 3, score_cutoff: 9, primary_cta: 'contact', clusters: ['a'], topic: 'Old topic',
      quality: 'strict', rybbit: { enabled: true }, my_unknown_key: { x: 1 },
    };
    writeFileSync(join(dir, 'seo.config.yaml'), yaml.dump(existing));

    await initCommand();

    expect(yaml.load(readFileSync(join(dir, 'seo.config.yaml'), 'utf8'))).toMatchObject(existing);
  });

  it('lets the analysis fill what an earlier failed init left empty', async () => {
    const failed = { repo: 'o/site', gsc_property: 'https://example.test/', topic: '', clusters: [], primary_cta: null, site_name: 'site', my_unknown_key: null };
    writeFileSync(join(dir, 'seo.config.yaml'), yaml.dump(failed));

    await initCommand();

    expect(yaml.load(readFileSync(join(dir, 'seo.config.yaml'), 'utf8'))).toMatchObject({
      topic: 'New topic from the analysis', clusters: ['new'], primary_cta: 'book_demo', site_name: 'site', my_unknown_key: null,
    });
  });

  const run = async (config) => {
    writeFileSync(join(dir, 'seo.config.yaml'), yaml.dump({ repo: 'o/site', gsc_property: 'https://example.test/', ...config }));
    await initCommand();
    return yaml.load(readFileSync(join(dir, 'seo.config.yaml'), 'utf8'));
  };

  it('writes the style analysis to the configured style_doc, not to a second document', async () => {
    generateStyleDoc.mockClear();

    const saved = await run({ style_doc: 'docs/voice.md' });

    expect(generateStyleDoc.mock.calls[0][1]).toBe('docs/voice.md');
    expect(saved.style_doc).toBe('docs/voice.md');
  });

  it('keeps hand-edited values when the analysis is rejected and every default accepted', async () => {
    const answer = prompt.getMockImplementation();
    prompt.mockImplementation(async (questions) => {
      const answers = await answer(questions);
      return 'confirm_analysis' in answers ? { ...answers, confirm_analysis: false } : answers;
    });
    const edited = { topic: 'My topic', clusters: ['mine', 'other'], primary_cta: 'newsletter_box' };

    expect(await run(edited)).toMatchObject(edited);
  });

  it.each([['de', ['de']], [[], ['en']]])('normalises locales %j', async (locales, expected) => {
    expect(await run({ locales, ...(locales.length ? {} : { locale: 'en' }) })).toMatchObject({ locales: expected, locale: expected[0] });
  });
});
