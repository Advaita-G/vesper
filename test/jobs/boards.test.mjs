import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { HttpError, fetchPublicJson, htmlToText, isInternshipTitle, loadCompanies, scoutJobs } from '../../src/jobs/boards.mjs';

const NOW = new Date('2026-12-22T01:00:00.000Z');
const company = (slug, ...boards) => ({ slug, name: slug.toUpperCase(), boards, github: null });
const ashbyJob = (id, title, extra = {}) => ({
  id, title, location: 'New York', isRemote: false, jobUrl: `https://jobs.ashbyhq.com/x/${id}`, applyUrl: `https://jobs.ashbyhq.com/x/${id}/application`, descriptionPlain: 'Build  things.\n\nShip.', isListed: true, ...extra,
});

/** Answers by company slug: a value, an Error to throw, or a list of those used one per request. */
function setup(replies) {
  const urls = [];
  const waits = [];
  const fetchJson = async (url, { signal }) => {
    assert.ok(signal instanceof AbortSignal);
    urls.push(url);
    const slug = Object.keys(replies).find((name) => url.includes(`/${name}`));
    const reply = Array.isArray(replies[slug]) ? replies[slug].shift() : replies[slug];
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return { urls, waits, options: { fetchJson, wait: async (ms) => waits.push(ms), now: () => NOW } };
}

describe('scoutJobs', () => {
  it('keeps a custom Greenhouse job link but opens the matching embedded application', async () => {
    const url = 'https://example.org/jobs?gh_jid=8128745';
    const post = { title: 'Software Engineer Intern', absolute_url: url };
    const { options } = setup({ coast: { jobs: [{ ...post, id: 8128745 }, { ...post, id: 2 }] } });
    const { jobs } = await scoutJobs({ companies: [company('coast', 'greenhouse')], ...options });
    assert.equal(jobs[0].url, url);
    assert.equal(jobs[0].applyUrl, 'https://job-boards.greenhouse.io/embed/job_app?for=coast&token=8128745');
    assert.equal(jobs[1].applyUrl, url);
  });

  it('reads all three boards into the Job shape', async () => {
    const { options } = setup({
      exa: { jobs: [ashbyJob('1', 'Software Engineer Intern', { secondaryLocations: [{ location: 'Remote, US' }] }), ashbyJob('2', 'Engineer'), ashbyJob('3', 'Hidden Intern', { isListed: false })] },
      brex: { jobs: [{ id: 7, title: 'Data Internship', location: { name: 'Seattle' }, absolute_url: 'https://boards.greenhouse.io/brex/7', content: '&lt;p&gt;R&amp;amp;D &amp;lt;3&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Be 18&lt;/li&gt;&lt;/ul&gt;' }] },
      acme: [[{ id: 'l1', text: 'Co-op, Hardware', categories: { location: 'Toronto' }, hostedUrl: 'https://jobs.lever.co/acme/l1', applyUrl: 'https://jobs.lever.co/acme/l1/apply', descriptionPlain: 'Hello', lists: [{ text: 'Needs', content: '<li>C++</li>' }] }]],
    });
    const { jobs, stats, problems } = await scoutJobs({ companies: [company('exa', 'ashby'), company('brex', 'greenhouse'), company('acme', 'lever')], ...options });
    assert.deepEqual(problems, []);
    assert.deepEqual(stats, { companies: 3, reached: 3, listings: 4, internships: 3 });
    assert.deepEqual(jobs[0], {
      id: 'ashby:exa:1', company: 'EXA', slug: 'exa', board: 'ashby', title: 'Software Engineer Intern', location: 'New York; Remote, US', remote: true, url: 'https://jobs.ashbyhq.com/x/1', applyUrl: 'https://jobs.ashbyhq.com/x/1/application', description: 'Build things.\nShip.', seenAt: NOW.toISOString(),
    });
    assert.equal(jobs[1].id, 'greenhouse:brex:7');
    assert.equal(jobs[1].description, 'R&D <3\n- Be 18');
    assert.equal(jobs[2].description, 'Hello\nNeeds\n- C++');
  });

  it('treats 404 as no board and keeps going after a broken company', async () => {
    const { options } = setup({ gone: new HttpError(404, 'u'), odd: { jobs: 'no' }, down: new Error('socket closed'), good: { jobs: [ashbyJob('1', 'Intern')] } });
    const companies = [company('gone', 'ashby'), company('odd', 'ashby'), company('down', 'ashby'), { slug: 'half' }, company('new', 'myspace'), company('good', 'ashby')];
    const { jobs, stats, problems } = await scoutJobs({ companies, ...options });
    assert.equal(jobs.length, 1);
    assert.equal(stats.reached, 1);
    assert.deepEqual(problems.map(({ slug, kind }) => [slug, kind]), [['odd', 'failed'], ['down', 'failed'], ['half', 'bad_company'], ['new', 'bad_company']]);
  });

  for (const status of [403, 429]) {
    it(`stops using a board after ${status} but reads the others`, async () => {
      const { options, urls } = setup({ a1: new HttpError(status, 'u'), b1: { jobs: [ashbyJob('1', 'Intern')] }, c1: { jobs: [] } });
      const { problems, stats } = await scoutJobs({ companies: [company('a1', 'ashby'), company('b1', 'ashby'), company('c1', 'greenhouse')], ...options });
      assert.equal(urls.length, 2);
      assert.equal(stats.reached, 1);
      assert.equal(problems.length, 1);
      assert.deepEqual([problems[0].kind, problems[0].status, problems[0].skipped], ['blocked', status, ['b1']]);
    });
  }

  it('retries a server error once, with a pause', async () => {
    const { options, urls, waits } = setup({ a1: [new HttpError(503, 'u'), { jobs: [ashbyJob('1', 'Intern')] }], b1: new HttpError(500, 'u') });
    const { jobs, problems } = await scoutJobs({ companies: [company('a1', 'ashby'), company('b1', 'ashby')], ...options });
    assert.equal(jobs.length, 1);
    assert.equal(urls.length, 4);
    assert.deepEqual(waits, [1000, 1000, 1000]);
    assert.equal(problems[0].status, 500);
  });

  it('does not pause between different hosts', async () => {
    const { options, waits } = setup({ a1: { jobs: [] }, b1: { jobs: [] } });
    await scoutJobs({ companies: [company('a1', 'ashby'), company('b1', 'greenhouse')], ...options });
    assert.deepEqual(waits, []);
  });

  it('reports a listing with an unsafe link and keeps the rest', async () => {
    const { options } = setup({ a1: { jobs: [ashbyJob('1', 'Intern', { jobUrl: 'javascript:alert(1)' }), ashbyJob('2', 'Intern'), null] } });
    const { jobs, problems } = await scoutJobs({ companies: [company('a1', 'ashby')], ...options });
    assert.deepEqual(jobs.map((job) => job.id), ['ashby:a1:2']);
    assert.equal(problems[0].kind, 'bad_listing');
  });
});

describe('fetchPublicJson', () => {
  it('names the reader and turns a bad status into an HttpError', async (t) => {
    const replies = [Response.json({ jobs: [] }), new Response('no', { status: 429 })];
    const mock = t.mock.method(globalThis, 'fetch', async () => replies.shift());
    assert.deepEqual(await fetchPublicJson('https://example.com/a'), { jobs: [] });
    assert.equal(mock.mock.calls[0].arguments[1].headers['user-agent'], 'vesper-job-reader');
    await assert.rejects(fetchPublicJson('https://example.com/a'), { name: 'HttpError', status: 429 });
  });
});

describe('isInternshipTitle', () => {
  it('keeps internships and co-ops only', () => {
    for (const title of ['SWE Intern', 'Interns, Summer', 'Internship (Data)', 'Engineering Co-op', 'Intern, Program Manager']) assert.equal(isInternshipTitle(title), true, title);
    for (const title of ['Internal Tools Engineer', 'International Sales', 'Cooperative Lead', 'Internship Program Manager', undefined]) assert.equal(isInternshipTitle(title), false, title);
  });
});

describe('htmlToText', () => {
  it('drops scripts, comments and unfinished tags and decodes entities', () => {
    assert.equal(htmlToText('<p>a&nbsp;b &#39;c&#x27;</p><script>x < 1</script><!-- > no --><div>3 < 5</div><a href="'), "a b 'c'\n3 < 5");
    assert.equal(htmlToText('&#9999999; &unknown;'), '&#9999999; &unknown;');
  });

  it('stays fast on hostile input', () => {
    const started = Date.now();
    htmlToText('<'.repeat(300_000));
    htmlToText('<a'.repeat(300_000));
    htmlToText('<script>'.repeat(100_000));
    htmlToText(' \t'.repeat(300_000));
    assert.ok(Date.now() - started < 2_000);
  });
});

describe('companies.json', () => {
  it('has well formed, unique companies', () => {
    const companies = loadCompanies();
    assert.equal(new Set(companies.map(({ slug }) => slug)).size, companies.length);
    for (const { slug, name, boards, github } of companies) {
      assert.ok(slug && name && boards.length > 0, slug);
      assert.ok(boards.every((board) => ['ashby', 'greenhouse', 'lever'].includes(board)), slug);
      assert.ok(github === null || /^[\w-]+$/.test(github), slug);
    }
  });
});
