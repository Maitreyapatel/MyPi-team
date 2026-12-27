// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The front door of MyPi Cloud in a real browser (0.35.1): the front page, sign-up while it is open, with
// a code and closed, sign-in, Reach out and its thank-you, an invite, the legal pages and the Operator
// page. Each at 1280, 390 and 320 pixels wide, light and dark, and with text at 200%: it shows what it is
// for, logs no error, does not scroll sideways, and every word can be read against what is behind it.
// MYPI_UI_SHOTS=DIR also saves each visit, the whole page, as DIR/<page>-<scheme>-<width>.png.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromePath, openChrome, type Chrome, type Scheme } from '../helpers/chrome.js';
import { ROOT } from '../helpers/cli.js';
import {
  app,
  cloudServer,
  newOperator,
  openToAll,
  signUp,
  v1,
  type Cloud,
  type Person,
} from '../helpers/cloud.js';
import { standInGitHub, type GitHubStandIn } from '../helpers/github.js';
import { postForm } from '../helpers/team.js';
import { tempDir } from '../helpers/tmp.js';

const DIST = join(ROOT, 'apps', 'dashboard', 'dist');
const ready = !!chromePath() && existsSync(join(DIST, 'index.html'));
const SHOTS = process.env.MYPI_UI_SHOTS ? resolve(process.env.MYPI_UI_SHOTS) : null;
const SIZES = [
  { width: 1280, height: 800, mobile: false },
  { width: 390, height: 844, mobile: true },
  { width: 320, height: 640, mobile: true },
];
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let gh: GitHubStandIn;
let ann: Person;
let invite: string;
let chrome: Chrome;
beforeAll(async () => {
  if (!ready) return;
  dir = await tempDir('mypi-front-door-');
  gh = standInGitHub();
  server = await cloudServer(dir.path, { assets: DIST, fetch: gh.fetch });
  ann = await newOperator(server, 'Ann');
  const team = (
    await v1<{ id: string }>(server.base, ann.token, 'POST', 'teams', { name: 'Acme Robotics' })
  ).body.id;
  invite = new URL(
    (
      await v1<{ link: string }>(server.base, ann.token, 'POST', `teams/${team}/invites`, {})
    ).body.link,
  ).pathname;
  chrome = await openChrome({ width: 1280, height: 800 });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
}, 60_000);
afterAll(async () => {
  await chrome?.close();
  await server?.close();
  await dir?.cleanup();
});

/**
 * Words that stand out less than 4.5 to 1 (3 to 1 for large ones) from what is behind them. Colours are
 * read as the browser computed them, with those that let some through laid over what is under them.
 */
const FAINT = `(() => {
  const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const rgba = (colour) => {
    canvas.clearRect(0, 0, 1, 1);
    canvas.fillStyle = colour;
    canvas.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  const over = (top, under) => top.slice(0, 3).map((c, i) => c * top[3] + under[i] * (1 - top[3]));
  const behind = (el) => {
    const layers = [];
    for (let at = el; at; at = at.parentElement) layers.push(rgba(getComputedStyle(at).backgroundColor));
    return layers.reverse().reduce((under, top) => over(top, under), [255, 255, 255]);
  };
  const light = (rgb) => {
    const [r, g, b] = rgb.map((c) => c / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const faint = [];
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const el = walk.currentNode.parentElement;
    const text = walk.currentNode.data.trim();
    if (!text || !el.checkVisibility() || el.closest('.trap, .skip, script, style, svg, [disabled], :disabled')) continue;
    const style = getComputedStyle(el);
    const under = behind(el);
    const [a, b] = [light(over(rgba(style.color), under)), light(under)].sort((x, y) => y - x);
    const ratio = (a + 0.05) / (b + 0.05);
    const size = parseFloat(style.fontSize);
    const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
    if (ratio < (large ? 3 : 4.5)) faint.push(ratio.toFixed(2) + ' ' + text.slice(0, 40));
  }
  return faint;
})()`;
const SIDEWAYS = 'document.documentElement.scrollWidth - document.documentElement.clientWidth';
/**
 * Words that would be broken in the middle, since their place is too narrow for them. Long addresses and
 * codes may be. Broken words do not run out of the page, so `SIDEWAYS` does not see them.
 */
const BROKEN = `(() => {
  const broken = [];
  const all = [...document.querySelectorAll('h1, h2, .big, li, p, dt, dd, label, legend, summary, button')];
  const before = document.body.style.overflowWrap;
  document.body.style.overflowWrap = 'normal';
  for (const el of all)
    if (el.checkVisibility() && !el.closest('.trap, .skip') && el.scrollWidth > el.clientWidth + 1 && el.clientWidth)
      broken.push(el.tagName + ' ' + el.textContent.trim().slice(0, 40) + ' ' + el.scrollWidth + ' in ' + el.clientWidth);
  document.body.style.overflowWrap = before;
  return broken;
})()`;

/**
 * Look at one page in every size and scheme. `says`: what must be on it. `app`: it is one of the
 * dashboard's, and is there once this holds.
 */
async function look(name: string, path: string, says: string[], app = '') {
  for (const size of SIZES)
    for (const scheme of ['light', 'dark'] as Scheme[]) {
      const where = `${name}, ${size.width}, ${scheme}`;
      await chrome.resize(size);
      await chrome.setScheme(scheme);
      server.ctx.hits.clear();
      await chrome.goto('about:blank');
      await chrome.goto(`${server.base}${path}`);
      await chrome.waitFor(
        `document.readyState === 'complete' && document.body.innerText.includes(${JSON.stringify(says[0])})`,
      );
      if (app) await chrome.waitFor(app);
      await chrome.evaluate('document.fonts.ready.then(() => true)');
      const shown = await chrome.evaluate<string>('document.body.innerText');
      for (const words of says) expect(shown, where).toContain(words);
      expect(await chrome.evaluate(SIDEWAYS), `${where}: scrolls sideways`).toBeLessThanOrEqual(0);
      expect(await chrome.evaluate(FAINT), `${where}: hard to read`).toEqual([]);
      if (!app) expect(await chrome.evaluate(BROKEN), `${where}: breaks words`).toEqual([]);
      if (SHOTS)
        writeFileSync(
          join(SHOTS, `${name}-${scheme}-${size.width}.png`),
          await chrome.screenshot(true),
        );
      // Text at 200%, as someone sets it in their browser: nothing runs out of the page. On a phone
      // the dashboard's own bars do, on each of its pages, so there it is held at 1280 only.
      if (scheme === 'light' && (!app || size.width === 1280)) {
        await chrome.evaluate("document.documentElement.style.fontSize = '200%'");
        expect(await chrome.evaluate(SIDEWAYS), `${where}, text at 200%`).toBeLessThanOrEqual(0);
        // At 320 a word of the title is wider than the page at this size: there it may break.
        if (!app && size.width !== 320)
          expect(await chrome.evaluate(BROKEN), `${where}, text at 200%: breaks words`).toEqual([]);
        if (SHOTS && size.width !== 320)
          writeFileSync(
            join(SHOTS, `${name}-text200-${size.width}.png`),
            await chrome.screenshot(true),
          );
      }
    }
  // A link that was used is answered with 410, which Chrome writes down as an error.
  expect(
    chrome.errors.filter((line) => !line.includes('410 (Gone)')),
    name,
  ).toEqual([]);
}
const signedIn = () => chrome.cookie(server.base, 'mypi_s', ann.cookie.replace(/^mypi_s=/, ''));

describe.skipIf(!ready)('the front door', () => {
  const FRONT = ['Your memory, your team, one place.', 'A team of up to 10, invited with a link'];

  it('with a code: the front page, sign-up and sign-in', async () => {
    await look('front-code', '/', [...FRONT, 'Create your account', 'you need a code']);
    await look('signup-code', '/signup?code=MYPI-ABCD-EFGH', ['Create your account']);
    await look('signin', '/signin', ['Sign in', 'Create an account']);
  }, 120_000);

  it('open: GitHub is the first button, and a code is there for whoever has one', async () => {
    await app(server.base, ann.cookie, 'POST', 'admin/github-signin', gh.keys);
    await openToAll(server, ann);
    await look('front-open', '/', [...FRONT, 'Continue with GitHub', 'I have an invite code']);
    await look('signup-open', '/signup', ['Create your account', 'Continue with GitHub']);
    await look('signin-github', '/signin', ['Sign in', 'Continue with GitHub']);
    const html = await fetch(`${server.base}/`).then((res) => res.text());
    const buttons = [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);
    expect(buttons).toEqual(['Continue with GitHub', 'Create account']);
  }, 120_000);

  it('Reach out, its thank-you, an invite, and what else a stranger reads', async () => {
    await look('contact', '/contact', ['Reach out', 'How many people?', 'On our own server']);
    await look('thank-you', '/contact?sent=1', ['Thank you', 'Your message is here.']);
    await look('invite', invite, ['Join the team Acme Robotics', 'Create account and join']);
    await look('privacy', '/privacy', ['Privacy', 'Acme Hosting runs MyPi Cloud.']);
    await look('terms', '/terms', ['Terms', 'What a free account on MyPi Cloud has']);
    await look('invite-used', '/i/mpi_00000000000000000000000000000000', ['Invite link']);
  }, 180_000);

  it('at every width from 320 to 1440, nothing runs out of the page or over something else', async () => {
    const wrong = { name: 'Eli', email: 'not an address', password: 'short', code: 'MYPI-NO' };
    for (const path of ['/', '/signup', '/signin', '/contact', invite])
      for (const width of [320, 360, 480, 640, 768, 863, 865, 900, 1024, 1280, 1440]) {
        await chrome.resize({ width, height: 900 });
        server.ctx.hits.clear();
        await chrome.goto('about:blank');
        await chrome.goto(`${server.base}${path}`);
        await chrome.waitFor(
          "document.readyState === 'complete' && !!document.querySelector('.card')",
        );
        await chrome.evaluate('document.fonts.ready.then(() => true)');
        const where = `${path.slice(0, 12)}, ${width}`;
        expect(await chrome.evaluate(SIDEWAYS), where).toBeLessThanOrEqual(0);
        // The words and the card stand beside each other, or under each other: never over.
        expect(
          await chrome.evaluate(`(() => {
            const boxes = [...document.querySelectorAll('main > *')].map((el) => el.getBoundingClientRect());
            return boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) =>
              a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1)).length;
          })()`),
          `${where}: something lies over something else`,
        ).toBe(0);
        if (SHOTS && [900, 1440].includes(width) && path.length < 10)
          writeFileSync(
            join(SHOTS, `width-${path.slice(1) || 'front'}-${width}.png`),
            await chrome.screenshot(true),
          );
      }
    // What went wrong is said at the top of the form, with what was typed still there.
    await chrome.setScheme('light');
    for (const size of SIZES.slice(0, 2)) {
      await chrome.resize(size);
      server.ctx.hits.clear();
      await chrome.goto(`${server.base}/signup`);
      await chrome.waitFor(
        "document.readyState === 'complete' && !!document.querySelector('details')",
      );
      await chrome.evaluate(`(() => {
        document.querySelector('details').open = true;
        const form = document.querySelector('form[action^="/signup"]');
        for (const [name, value] of Object.entries(${JSON.stringify(wrong)})) form.elements[name].value = value;
        form.noValidate = true;
        form.querySelector('button').click();
      })()`);
      await chrome.waitFor(
        "document.querySelector('[role=alert]')?.innerText.includes('valid email')",
      );
      expect(await chrome.evaluate("document.querySelector('details').open")).toBe(true);
      expect(
        await chrome.evaluate(
          'document.querySelector(\'form[action^="/signup"]\').elements.name.value',
        ),
      ).toBe('Eli');
      if (SHOTS)
        writeFileSync(
          join(SHOTS, `signup-wrong-light-${size.width}.png`),
          await chrome.screenshot(true),
        );
    }
    chrome.errors.length = 0;
  }, 120_000);

  it('closed: nobody is asked for anything they cannot use', async () => {
    await app(server.base, ann.cookie, 'POST', 'admin/signup', { who: 'closed' });
    await look('front-closed', '/', [...FRONT, 'New accounts are closed', 'Sign in']);
    await look('signup-closed', '/signup', ['New accounts are closed']);
    await look('invite-closed', invite, ['New accounts are closed for now.', 'Sign in and join']);
    await app(server.base, ann.cookie, 'POST', 'admin/signup', { who: 'open' });
  }, 120_000);

  it('the dashboard’s Operator page, a full team’s invites, and what an account stores', async () => {
    server.ctx.hits.clear();
    for (const [name, company, message, people, place] of [
      ['Chen', 'Acme', 'We have our own machines.\nCan MyPi run there?', '50', 'own'],
      ['Dara', 'Acme Web', '', 'more', 'cloud'],
    ] as const)
      await postForm(`${server.base}/contact`, {
        ...{ name, company, message, people, place },
        email: `${name.toLowerCase()}@acme.example`,
      });
    await app(server.base, ann.cookie, 'POST', 'admin/team-size', {
      team: 'acme-robotics',
      people: 1,
    });
    await signedIn();
    const there = "document.querySelectorAll('.request').length === 2";
    await look('operator', '/app#/operator', ['Who may sign up', 'Reach out', 'Chen'], there);
    const full = "document.body.innerText.includes('Create invite link')";
    const words = ['1 of 1', 'This team can have up to 1 person. For more, reach out to us.'];
    await look('team-full', '/app#/t/acme-robotics/invites', words, full);
    // Her Today says how many wait, and nothing of what they say.
    const waits = "document.body.innerText.includes('requests wait')";
    await look('today', '/app#/', ['2 requests wait for an answer', 'To review'], waits);
    expect(await chrome.evaluate<string>('document.body.innerText')).not.toContain('Chen');
    // Someone who is no operator sees what they store.
    const ben = await signUp(server, 'Ben');
    await chrome.cookie(server.base, 'mypi_s', ben.cookie.replace(/^mypi_s=/, ''));
    const stored = "document.body.innerText.includes('Your account')";
    await look('account-data', '/app#/account/data', ['What you store here', 'of 100 MB'], stored);
    await chrome.forgetCookies();
  }, 120_000);
});

describe.skipIf(!ready)('the front door, by keyboard', () => {
  /** What has the focus, in words, and whether that can be seen. */
  const FOCUS = `(() => {
    const el = document.activeElement;
    const { outlineStyle, outlineWidth } = getComputedStyle(el);
    const label = el.labels?.[0]?.textContent ?? el.textContent.trim();
    return { what: el.tagName.toLowerCase() + ' ' + label, seen: outlineStyle !== 'none' && parseFloat(outlineWidth) >= 2 };
  })()`;
  beforeAll(() => chrome.forgetCookies());
  const walk = async (path: string, steps: number) => {
    await chrome.resize({ width: 1280, height: 800 });
    await chrome.goto('about:blank');
    await chrome.goto(`${server.base}${path}`);
    await chrome.waitFor("document.readyState === 'complete' && !!document.querySelector('main')");
    const stops: string[] = [];
    for (let i = 0; i < steps; i++) {
      await chrome.press('Tab');
      const at = await chrome.evaluate<{ what: string; seen: boolean }>(FOCUS);
      expect(at.seen, `${path}: ${at.what} shows no focus`).toBe(true);
      stops.push(at.what);
    }
    return stops;
  };

  it('goes from the top to the form, and never into what nobody sees', async () => {
    server.ctx.hits.clear();
    expect(await walk('/', 10)).toEqual([
      'a Skip to the page',
      'a MyPi Cloud',
      'a What is MyPi?',
      'a Guides',
      'a Sign in',
      'a Reach out to us',
      'a Run it yourself',
      'button Continue with GitHub',
      'summary I have an invite code',
      'a terms',
    ]);
    const form = await walk('/contact', 13);
    expect(form.slice(5)).toEqual([
      'input Name',
      'input Work email',
      'input Company',
      'select How many people?',
      // One stop for the two choices, as the arrow keys go between them.
      'input On MyPi Cloud',
      'textarea Message (optional)',
      'button Send',
      'a What is kept, and for how long',
    ]);
    expect(form.join()).not.toContain('Leave this empty');
  }, 60_000);

  it('a code can be typed and sent without a mouse', async () => {
    server.ctx.hits.clear();
    await walk('/signup', 6);
    // On the summary: Enter opens it, and Tab goes on into the form.
    expect(await chrome.evaluate(`${FOCUS}.what`)).toBe('button Continue with GitHub');
    await chrome.press('Tab');
    await chrome.press('Enter');
    await chrome.waitFor("document.querySelector('details').open");
    await chrome.press('Tab');
    expect(await chrome.evaluate(`${FOCUS}.what`)).toBe('input Name');
    const code = server.code();
    await chrome.evaluate(`(() => {
      const set = (name, value) => (document.querySelector('form [name=' + name + ']:not([type=hidden])').value = value);
      set('name', 'Eli'); set('email', 'eli@example.com'); set('password', 'correct horse battery'); set('code', ${JSON.stringify(code)});
      document.querySelector('form [name=code]').focus();
    })()`);
    // Enter in the last field is "Create account", not the GitHub button beside it.
    await chrome.press('Enter');
    await chrome.waitFor("location.pathname.startsWith('/app')");
    await chrome.waitFor("document.body.innerText.includes('Today')");
    expect(
      server.ctx.db.prepare("SELECT password IS NOT NULL AS p FROM users WHERE name = 'Eli'").get(),
    ).toEqual({ p: 1 });
    await chrome.forgetCookies();
  }, 60_000);
});
