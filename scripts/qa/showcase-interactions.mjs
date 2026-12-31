// node scripts/qa/showcase-interactions.mjs --base http://127.0.0.1:8000/ [--out /path/to/evidence]
// Requires desktop's Playwright or LOCI_PLAYWRIGHT pointing to a Playwright module.
// Chrome is the default. --browser webkit uses a preinstalled Playwright WebKit.
// --only 'theme|raw' selects named checks for a focused rerun.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    base: { type: 'string', default: 'https://sidd-bme.github.io/loci-app/' },
    browser: { type: 'string', default: 'chrome' },
    only: { type: 'string' },
    out: { type: 'string' },
  },
});
assert.match(values.browser, /^(chrome|webkit)$/);
const base = new URL(values.base);
assert.match(base.protocol, /^https?:$/);
assert.ok(base.pathname.endsWith('/') && !base.search && !base.hash, '--base must be a site directory URL');
const selection = values.only ? new RegExp(values.only, 'i') : null;

const desktopRequire = createRequire(new URL('../../desktop/package.json', import.meta.url));
const { chromium, webkit } = desktopRequire(
  process.env.LOCI_PLAYWRIGHT ? resolve(process.env.LOCI_PLAYWRIGHT) : 'playwright',
);
const browser = await (values.browser === 'webkit'
  ? webkit.launch({ headless: true })
  : chromium.launch({ channel: 'chrome', headless: true }));

const WAIT = 7000;
const PIXEL = 1;
const ANCHORS = [
  'top', 'workspace', 'nuclei', 'automation', 'agent-results', 'modes', 'workflows', 'cross-channel', 'review', 'spatial',
  'models-overview', 'engineering', 'repeat', 'assistant', 'film',
  'download', 'specimen', 'compare',
];
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const TABLET = { width: 768, height: 1024 };
const NARROW = { width: 320, height: 720 };
const report = { base: base.href, browser: values.browser, version: browser.version(), checks: [] };

async function check(name, contextOptions, run, { expectedResourceFailures = false } = {}) {
  if (selection && !selection.test(name)) return;
  const context = await browser.newContext(contextOptions);
  const page = await context.newPage();
  page.setDefaultTimeout(WAIT);
  page.setDefaultNavigationTimeout(WAIT * 2);
  const entry = { name, evidence: [], errors: [] };
  report.checks.push(entry);
  page.on('pageerror', error => entry.errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error' && !expectedResourceFailures) entry.errors.push(message.text());
  });
  try {
    await run(page, entry.evidence);
    assert.deepEqual(entry.errors, [], 'browser errors');
    entry.passed = true;
    console.log(`PASS ${name}`);
  } catch (error) {
    entry.passed = false;
    entry.failure = error.stack;
    console.error(`FAIL ${name}\n${error.message}`);
    if (values.out) {
      const file = resolve(values.out, `${values.browser}-${name.replace(/[^a-z0-9]+/gi, '-')}.png`);
      await page.screenshot({ path: file, timeout: WAIT }).catch(err => entry.errors.push(err.message));
    }
  } finally {
    await context.close();
  }
}

async function visit(page, hash = '', { waitForFonts = true } = {}) {
  const response = await page.goto(new URL(hash, base).href, { waitUntil: 'domcontentloaded' });
  assert.ok(response?.ok(), `could not open ${base.href}${hash}`);
  if (waitForFonts) await page.waitForFunction(() => document.fonts.status === 'loaded');
}

async function visitMixer(page) {
  await visit(page, '#cross-channel');
  // The registered layers load on intersection. Font and poster layout can
  // move the field between initial fragment navigation and that first paint.
  await page.locator('#cross-channel .mix-field').scrollIntoViewIfNeeded();
}

function twoFrames(page) {
  return page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

function near(actual, expected, description) {
  assert.ok(Math.abs(actual - expected) <= PIXEL, `${description}: ${expected} → ${actual} CSS px`);
}

async function exerciseLayoutAndPlates(page, evidence) {
  await twoFrames(page);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= PIXEL, `unexpected horizontal overflow: ${overflow}px`);

  const heroImg = page.locator('.hero-plate img');
  await heroImg.waitFor({ state: 'visible' });
  const heroDims = await heroImg.evaluate(async img => {
    await img.decode();
    return { w: img.naturalWidth, h: img.naturalHeight, alt: img.alt };
  });
  assert.ok(heroDims.w >= 1200 && heroDims.h >= 800 && heroDims.alt.trim().length > 10, 'hero plate loads cleanly');

  if (await page.locator('.start-tour').isVisible()) {
    await page.locator('.start-tour').click();
    await page.locator('.hero[data-inside]:not([data-cropped])').waitFor();
  }
  // The Model Zoo is now a desktop recording in the opening index.
  await page.locator('#choose-analysis').click();
  const modelPreview = page.locator('#analysis img');
  await modelPreview.waitFor({ state: 'visible' });
  assert.deepEqual(await modelPreview.evaluate(async el => {
    await el.decode();
    return [el.naturalWidth, el.naturalHeight];
  }), [1366, 900], 'Model Zoo capture at native resolution');

  await page.locator('#builds > summary').click();
  const downloads = page.locator('.download-table-wrap');
  await downloads.waitFor({state: 'visible'});
  assert.ok(await downloads.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'downloads fit without horizontal scrolling');

  await visit(page, 'examples.html#modes');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  const plates = page.locator('#modes .modality-plate');
  assert.equal(await plates.count(), 6, 'all six modality plates visible');
  const srcs = new Set();
  for (let i = 0; i < 6; i++) {
    const img = plates.nth(i).locator('img');
    await img.scrollIntoViewIfNeeded();
    const info = await img.evaluate(async el => {
      await el.decode();
      const box = el.getBoundingClientRect();
      return { src: el.currentSrc, w: el.naturalWidth, h: el.naturalHeight, rw: box.width, rh: box.height, alt: el.alt };
    });
    assert.ok(info.w > 800 && info.h > 600 && info.rw > 100 && info.rh > 80 && info.alt.trim(), `plate ${i} valid`);
    srcs.add(info.src);
  }
  assert.equal(srcs.size, 6, 'each modality plate renders a distinct capture');

  const rows = await plates.evaluateAll(nodes => nodes.map(node => ({
    left: node.getBoundingClientRect().left,
    tracks: Array.from(node.children, child => child.getBoundingClientRect().top),
  })));
  let first;
  for (const row of rows) {
    if (!first || row.left === first.left) first = row;
    assert.equal(row.tracks.length, 4);
    row.tracks.forEach((top, i) => near(top, first.tracks[i], 'aligned image, heading, description and divider'));
  }

  evidence.push({ overflow, heroDims, plates: srcs.size });
}

async function exerciseTheme(page) {
  const toggle = page.getByRole('switch', { name: 'Dark theme', exact: true });
  assert.equal(await toggle.count(), 1);
  assert.equal(await toggle.getAttribute('aria-checked'), 'false', 'light Archival Paper is the default');
  assert.equal(await toggle.getAttribute('title'), 'Switch to dark theme');
  const initialBox = await toggle.boundingBox();
  assert.ok(initialBox.width >= 44 && initialBox.height >= 44, 'the theme switch has a 44x44 touch target');

  const headingType = await page.locator('#hero-heading').evaluate(async heading => {
    await document.fonts.ready;
    return {
      loaded: [...document.fonts].some(face => face.family === 'IBM Plex Sans' && face.status === 'loaded'),
      family: getComputedStyle(heading).fontFamily.split(',')[0].replace(/["']/g, ''),
    };
  });
  assert.equal(headingType.loaded, true, 'self-hosted IBM Plex Sans loaded');
  assert.equal(headingType.family, 'IBM Plex Sans');

  const colors = () => page.locator('body').evaluate(node => {
    const style = getComputedStyle(node);
    return [style.backgroundColor, style.color];
  });
  const lightColors = await colors();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await twoFrames(page);
  assert.equal(await toggle.getAttribute('aria-checked'), 'false', 'system dark preference does not override light default');
  assert.deepEqual(await colors(), lightColors);

  await toggle.press('Space');
  assert.equal(await toggle.getAttribute('aria-checked'), 'true');
  assert.equal(await toggle.getAttribute('title'), 'Switch to light theme');
  await twoFrames(page);
  const darkColors = await colors();
  assert.notDeepEqual(darkColors, lightColors, 'Space switches to dark Obsidian Optics palette');
  assert.deepEqual(await toggle.boundingBox(), initialBox);
  assert.equal(await toggle.locator('.eclipse-shadow').evaluate(node => getComputedStyle(node).transitionDuration), '0s', 'reduced motion is immediate');

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.getElementById('theme-toggle').getAttribute('aria-checked') === 'true');
  assert.deepEqual(await colors(), darkColors, 'explicit dark choice survives reload');

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await toggle.press('Enter');
  assert.equal(await toggle.getAttribute('aria-checked'), 'false');
  assert.ok(await toggle.locator('.eclipse-shadow').evaluate(node => parseFloat(getComputedStyle(node).transitionDuration)) > 0, 'motion-enabled switch animates');

  const peer = await page.context().newPage();
  try {
    await peer.goto(base.href, { waitUntil: 'domcontentloaded' });
    await peer.getByRole('switch', { name: 'Dark theme', exact: true }).click();
    await page.waitForFunction(() => document.getElementById('theme-toggle').getAttribute('aria-checked') === 'true');
  } finally {
    await peer.close();
  }
}

async function exerciseMobileMenu(page) {
  const menu = page.locator('.mobile-menu');
  const summary = menu.locator('summary');
  assert.ok(await summary.isVisible());
  const nav = menu.getByRole('navigation', { name: /\S/ });
  const links = menu.locator('nav a');
  assert.equal(await menu.evaluate(node => node.open), false);
  assert.equal(await nav.count(), 0);
  await summary.press('Enter');
  assert.equal(await nav.count(), 1);
  await page.keyboard.press('Tab');
  assert.ok(await links.first().evaluate(node => node === document.activeElement));
  await page.keyboard.press('Tab');
  assert.ok(await links.nth(1).evaluate(node => node === document.activeElement));
  await page.keyboard.press('Shift+Tab');
  assert.ok(await links.first().evaluate(node => node === document.activeElement));
  await page.keyboard.press('Escape');
  assert.equal(await menu.evaluate(node => node.open), false);
  assert.ok(await summary.evaluate(node => node === document.activeElement), 'Escape restores menu focus');
  await summary.click();
  await menu.locator('a[href="#download"]').click();
  assert.equal(new URL(page.url()).hash, '#download');
  assert.equal(await menu.evaluate(node => node.open), false);
}

function stageGeometry(stage) {
  return stage.evaluate(node => {
    const image = node.querySelector('img');
    const clip = node.getBoundingClientRect();
    const box = image.getBoundingClientRect();
    return {
      natural: { width: image.naturalWidth, height: image.naturalHeight },
      image: { width: box.width, height: box.height },
      overflow: { width: node.scrollWidth - node.clientWidth, height: node.scrollHeight - node.clientHeight },
      extent: { width: node.scrollWidth, height: node.scrollHeight },
      offsets: { x: node.scrollLeft, y: node.scrollTop },
      edges: { left: box.left - clip.left, top: box.top - clip.top, right: clip.right - box.right, bottom: clip.bottom - box.bottom },
      fit: getComputedStyle(image).objectFit,
      page: { x: scrollX, y: scrollY },
    };
  });
}

async function exerciseModal(page) {
  const dialog = page.locator('#image-dialog');
  const opener = page.locator('.hero-plate a.open-image');
  assert.equal(await dialog.count(), 1);
  const url = page.url();
  const historyLength = await page.evaluate(() => history.length);
  await opener.press('Enter');
  await dialog.waitFor({ state: 'visible' });
  assert.equal(page.url(), url);
  assert.equal(await page.evaluate(() => history.length), historyLength);
  const image = dialog.locator('img');
  await page.waitForFunction(() => document.querySelector('#image-dialog img')?.naturalWidth > 0);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.ok(await opener.evaluate(node => node === document.activeElement), 'Escape restores trigger focus');

  const close = dialog.locator('button.close-image');
  const zoom = dialog.locator('button.zoom-image');
  const stageId = await zoom.getAttribute('aria-controls');
  const stage = dialog.getByRole('region').and(dialog.locator(`[id="${stageId}"]`));
  await opener.click();
  await dialog.waitFor({ state: 'visible' });
  assert.equal(await zoom.getAttribute('aria-pressed'), 'false');
  const fit = await stageGeometry(stage);
  assert.equal(fit.fit, 'contain');

  await zoom.press('Space');
  assert.equal(await zoom.getAttribute('aria-pressed'), 'true');
  const actual = await stageGeometry(stage);
  near(actual.image.width, actual.natural.width, 'actual pixels width');
  near(actual.image.height, actual.natural.height, 'actual pixels height');
  assert.ok(actual.overflow.width > 0 && actual.overflow.height > 0);

  await stage.focus();
  await page.keyboard.press('Home');
  await close.click();
  await dialog.waitFor({ state: 'hidden' });
  assert.ok(await opener.evaluate(node => node === document.activeElement));
}

async function exerciseNoScript(page) {
  const ids = await page.locator('[id]').evaluateAll(nodes => nodes.map(node => node.id));
  for (const id of ANCHORS) assert.equal(ids.filter(value => value === id).length, 1, `anchor #${id}`);
  const instructions = page.locator('loci-connection ol li');
  assert.equal(await instructions.count(), 6, 'six readable MCP fallback steps');
  for (const step of await instructions.all()) assert.ok(await step.isVisible());
  assert.ok(await page.locator('.colony-study figure img').isVisible(), 'static four-panel figure visible without JS');
  assert.ok(await page.locator('#trace-workbench img').isVisible(), 'full field visible without JS');
  assert.equal(await page.locator('img[src*="media/measurement/"], script[src="measurement-lab.js"]').count(), 0);
  await page.locator('footer a[href="examples.html#specimen"]').click();
  assert.equal(page.url(), new URL('examples.html#specimen', base).href);
  // The URL can change before the examples document and image arrive.
  const fallback = page.locator('#specimen-fallback');
  await fallback.waitFor({ state: 'visible' });
  assert.deepEqual(await fallback.evaluate(async img => {
    await img.decode();
    return [img.naturalWidth, img.naturalHeight];
  }), [1024, 1024]);
  assert.ok(await page.locator('#specimen-fallback').isVisible());
  assert.equal(await page.locator('#specimen-z').isDisabled(), true);
}

// The old close-up is no longer a homepage example. Keep the archived binary
// study under test using an isolated component fixture outside the Pages bundle.
async function mountMeasurementStudy(page) {
  const url = new URL('measurement-fixture.html', base);
  await page.route(url.href, route => route.fulfill({contentType:'text/html', body:`<!doctype html>
    <meta charset="utf-8">
    <script src="measurement-lab.js" defer></script>
    <section id="cross-channel">
      <div id="measurement-labels-well"><img id="labels-selected-mask"><img id="labels-hover-mask"></div>
      <div id="measurement-actin-well">
        <img id="measurement-actin-fallback" src="media/measurement/actin-raw.webp">
        <img id="measurement-mask"><img id="measurement-hover-mask">
        <canvas width="256" height="256" id="raw-actin-canvas" hidden></canvas>
      </div>
      <span id="raw-probe-ring"></span>
      <div id="raw-window-controls">
        <input type="range" min="450" max="1470" step="2" value="500" id="raw-win-low">
        <input type="range" min="470" max="1494" step="2" value="1030" id="raw-win-high">
        <output id="raw-win-low-val"></output><output id="raw-win-high-val"></output>
        <button id="raw-win-reset">Reset</button>
      </div>
      <div id="measurement-pills" role="radiogroup"></div><div id="measurement-readout"></div>
      <span id="raw-probe-coord"></span><span id="raw-probe-display"></span>
      <span id="raw-probe-raw"></span><span id="raw-mask-mean"></span>
    </section>
    <section id="revision-diff">
      <button data-rev-mode="parent">Original</button><button data-rev-mode="child">Edited</button>
      <button data-rev-mode="diff">Delta</button>
      <canvas width="256" height="256" id="rev-canvas" hidden></canvas>
      <svg viewBox="0 0 256 256" width="256" height="256" id="rev-svg"></svg>
      <span id="rev-stat-count"></span><span id="rev-stat-mean"></span><span id="rev-stat-nn"></span>
      <span id="rev-stat-dist"></span><span id="rev-stat-delta"></span><span id="rev-status-line"></span>
    </section>`}));
  await page.goto(url.href);
}


async function exerciseRawContrastInvariance(page, evidence) {
  const factsRes = await page.request.get(new URL('media/measurement/facts.json', base).href);
  assert.ok(factsRes.ok());
  const { observations } = await factsRes.json();
  assert.deepEqual(observations.map(row => row.label), [1, 2, 3, 4, 5, 6]);

  await mountMeasurementStudy(page);
  await page.locator('#cross-channel[data-raw-state="ready"]').waitFor();
  const canvas = page.locator('#raw-actin-canvas');
  await canvas.waitFor({ state: 'visible' });
  assert.equal(await page.locator('#measurement-actin-fallback').isHidden(), true);

  const readState = () => page.evaluate(() => ({
    coord: document.getElementById('raw-probe-coord')?.textContent.trim(),
    display: document.getElementById('raw-probe-display')?.textContent.trim(),
    raw: document.getElementById('raw-probe-raw')?.textContent.trim(),
    mean: document.getElementById('raw-mask-mean')?.textContent.trim(),
    hash: document.getElementById('raw-actin-canvas')?.toDataURL(),
  }));

  const before = await readState();
  assert.equal(before.mean, '644.50 counts');

  // Change display window: 8-bit rendered brightness and canvas must shift; raw pixel and mask mean must stay invariant.
  await page.locator('#raw-win-low').fill('580');
  await page.locator('#raw-win-low').dispatchEvent('input');
  await page.locator('#raw-win-high').fill('760');
  await page.locator('#raw-win-high').dispatchEvent('input');
  const tightened = await readState();
  assert.notEqual(tightened.display, before.display, 'windowing changes 8-bit rendered brightness');
  assert.notEqual(tightened.hash, before.hash, 'windowing updates rendered canvas pixels');
  assert.equal(tightened.raw, before.raw, 'raw 16-bit detector pixel stays invariant under windowing');
  assert.equal(tightened.mean, before.mean, 'object raw mean stays invariant under windowing');

  await page.locator('#raw-win-reset').click();
  const reset = await readState();
  assert.equal(reset.display, before.display, 'reset restores default 500–1030 window');
  assert.equal(reset.raw, before.raw);

  // Verify all 6 objects match facts.json exactly and keyboard radiogroup wraps
  for (const row of observations) {
    const id = String(row.label);
    const pill = page.locator(`#measurement-pills [role="radio"][data-mask-id="${id}"]`);
    await pill.click();
    assert.equal(await pill.getAttribute('aria-checked'), 'true');
    assert.equal((await page.locator('#raw-mask-mean').innerText()).trim(), `${row.mean_raw.toFixed(2)} counts`);
    const text = (await page.locator('#measurement-readout').innerText()).replace(/[,\u00A0\u202F]/g, '');
    assert.match(text, new RegExp(`\\bCell\\s+${id}\\b`));
    assert.ok(text.includes(row.mean_raw.toFixed(2)), text);
    assert.ok(text.includes(String(row.pixels)), text);
    assert.equal(/touches the edge/i.test(text), row.touches_crop_edge);
  }
  await page.locator('#measurement-pills [role="radio"][data-mask-id="6"]').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.locator('#measurement-pills [role="radio"][aria-checked="true"]').getAttribute('data-mask-id'), '1');
  evidence.push({ before: before.display, tightened: tightened.display, invariantRaw: before.raw, invariantMean: before.mean });
}

async function exerciseRevisionDiff(page, evidence) {
  await mountMeasurementStudy(page);
  await page.locator('#revision-diff[data-revision-state="ready"]').waitFor();
  const canvas = page.locator('#rev-canvas');
  await canvas.waitFor({ state: 'visible' });

  const snapshot = () => page.evaluate(() => ({
    count: document.getElementById('rev-stat-count')?.textContent.trim(),
    mean: document.getElementById('rev-stat-mean')?.textContent.trim(),
    nn: document.getElementById('rev-stat-nn')?.textContent.trim(),
    dist: document.getElementById('rev-stat-dist')?.textContent.trim(),
    delta: document.getElementById('rev-stat-delta')?.textContent.trim(),
    img: document.getElementById('rev-canvas')?.toDataURL(),
    lineCount: document.querySelectorAll('#rev-svg line').length,
  }));

  const parent = await snapshot();
  assert.equal(parent.count, '6 cells');
  assert.equal(parent.mean, '736.60 counts');
  assert.equal(parent.nn, 'Cell 1');
  assert.equal(parent.dist, '8.90 µm');
  assert.equal(parent.lineCount, 1);

  await page.locator('[data-rev-mode="child"]').click();
  const child = await snapshot();
  assert.equal(child.count, '5 cells');
  assert.equal(child.mean, '736.60 counts', 'Cell 2 raw β-actin mean remains invariant in child revision');
  assert.equal(child.nn, 'Cell 3', 'Cell 2 nearest neighbor shifts to Cell 3 after removing Cell 1');
  assert.equal(child.dist, '11.81 µm');
  assert.equal(child.delta, '2,000 pixels removed (Cell 1)');
  assert.notEqual(child.img, parent.img);
  assert.equal(child.lineCount, 1);

  await page.locator('[data-rev-mode="diff"]').click();
  const diff = await snapshot();
  assert.equal(diff.delta, '2,000 edited pixels');
  assert.notEqual(diff.img, child.img);
  assert.equal(diff.lineCount, 0);
  evidence.push({ parent: parent.nn, child: child.nn, delta: diff.delta });
}

async function exerciseComparison(page, evidence) {
  const sources = {
    dense: ['cell-field/raw.webp', 'cell-field/labels.webp', 1024, 704],
    cellpose: ['models/cellpose-sam-v2/original.webp', 'models/cellpose-sam-v2/overlay.webp', 924, 624],
    puma: ['models/puma-tissue-cpu/original.webp', 'models/puma-tissue-cpu/overlay.webp', 1024, 1024],
    stardist: ['models/stardist-2d-versatile-fluo/original.webp', 'models/stardist-2d-versatile-fluo/overlay.webp', 640, 512],
  };
  await visit(page, '#review');
  const tab = id => page.locator(`.wipe-tab[data-wipe-id="${id}"]`);
  const state = () => page.evaluate(() => ({
    tab: document.querySelector('.wipe-tab[aria-pressed="true"]')?.dataset.wipeId,
    files: ['wipe-before', 'wipe-after'].map(id => {
      const img = document.getElementById(id);
      return [img.src, img.currentSrc, img.naturalWidth, img.naturalHeight, img.alt];
    }),
    label: document.getElementById('wipe-label-right').innerText,
    caption: document.getElementById('wipe-caption').innerText,
  }));

  const assertPair = async id => {
    const [before, after, width, height] = sources[id];
    await page.waitForFunction(targetId => document.querySelector('.wipe-tab[aria-pressed="true"]')?.dataset.wipeId === targetId, id);
    await page.waitForFunction(([b, a]) => [b, a].every((suffix, i) => {
      const img = document.getElementById(i ? 'wipe-after' : 'wipe-before');
      return img.complete && img.naturalWidth && img.currentSrc.endsWith('/' + suffix);
    }), [before, after]);
    const current = await state();
    assert.equal(await page.locator('.wipe-tab[aria-pressed="true"]').count(), 1);
    for (const [index, file] of [before, after].entries()) {
      const [src, visible, w, h, alt] = current.files[index];
      assert.equal(src, new URL('media/' + file, base).href);
      assert.equal(visible, src);
      assert.deepEqual([w, h], [width, height]);
      assert.ok(alt.trim());
    }
    evidence.push(current.tab);
    return current;
  };

  await page.locator('#wipe-stage').scrollIntoViewIfNeeded();
  const startingPair = await assertPair('dense');
  const overlayURL = new URL('media/' + sources.puma[1], base).href;
  await page.evaluate(url => {
    const decode = HTMLImageElement.prototype.decode;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    window.wipeDecodeProbe = { pending: false, release };
    HTMLImageElement.prototype.decode = async function () {
      await decode.call(this);
      if (this.src === url) {
        window.wipeDecodeProbe.pending = true;
        await gate;
        HTMLImageElement.prototype.decode = decode;
      }
    };
  }, overlayURL);
  try {
    await tab('puma').click();
    await page.waitForFunction(() => window.wipeDecodeProbe.pending);
    assert.deepEqual(await state(), startingPair, 'source and overlay stay paired while partner decodes');
    await tab('stardist').click();
    await assertPair('stardist');
  } finally {
    await page.evaluate(() => window.wipeDecodeProbe.release());
  }
  await twoFrames(page);
  assert.equal((await state()).tab, 'stardist', 'late decoder cannot overwrite newer selection');
  for (const id of ['puma', 'cellpose', 'dense']) {
    await tab(id).click();
    await assertPair(id);
  }
  await page.locator('#wipe-range').fill('30');
  await page.locator('#wipe-range').dispatchEvent('input');
  assert.equal(await page.locator('#wipe-stage').evaluate(el => el.style.getPropertyValue('--wipe-pos')), '30%');
}

async function exerciseManualDiagram(page) {
  const diagram = page.locator('loci-connection');
  const steps = diagram.getByRole('group').getByRole('button');
  assert.equal(await steps.count(), 6);
  const activeIndex = () => steps.evaluateAll(nodes => nodes.findIndex(node => node.getAttribute('aria-current') === 'step'));
  const descriptions = new Set();
  await diagram.scrollIntoViewIfNeeded();
  await steps.first().focus();
  assert.equal(await activeIndex(), 0);
  for (let i = 0; i < 6; i++) {
    if (i > 0) await page.keyboard.press('ArrowRight');
    const selected = steps.nth(i);
    assert.equal(await activeIndex(), i);
    const caption = diagram.locator(`[id="${await selected.getAttribute('aria-controls')}"]`);
    const desc = (await caption.locator('p').innerText()).trim();
    assert.ok(desc.length > 10);
    descriptions.add(desc);
  }
  assert.equal(descriptions.size, 6);
  await page.keyboard.press('Home');
  assert.equal(await activeIndex(), 0);
  await steps.first().blur();
  await page.waitForTimeout(2100);
  assert.equal(await activeIndex(), 0, 'manual MCP diagram never auto-advances while reading');
}

async function exerciseDownloadsAndCitation(page) {
  await visit(page, '#download');
  const storeLinks = page.locator('a[href="https://apps.microsoft.com/detail/9N9HLLK187WN"]');
  assert.ok((await storeLinks.count()) >= 2, 'Microsoft Store link present in hero and download matrix');
  for (const selector of ['.hero-downloads a', '.download-table tbody tr a']) {
    const links = page.locator(selector);
    assert.match(await links.nth(0).getAttribute('href'), /beta\.6-darwin-arm64\.zip$/);
    assert.equal(await links.nth(1).getAttribute('href'), 'https://apps.microsoft.com/detail/9N9HLLK187WN');
  }
  await page.locator('#builds > summary').click();
  const storeRowText = (await page.locator('.download-table tbody tr').nth(1).innerText()).toLowerCase();
  assert.ok(storeRowText.includes('1.0.177.0') && storeRowText.includes('store'), 'Store row lists 1.0.177.0');
  assert.equal(storeRowText.includes('unsigned'), false, 'Store row carries no unsigned warning');

  // Checksums stay collapsed by default at the bottom and expand on demand
  const checksumDetails = page.locator('#checksums');
  assert.equal(await checksumDetails.evaluate(el => el.open), false, 'SHA-256 checksums start collapsed');
  await checksumDetails.locator('summary').click();
  const checksumText = await checksumDetails.innerText();
  assert.ok(checksumText.includes('7f6a4e2af36bfdaddc337fdfb8f33759e0cf8c039272cee222fbb0e15f1be853'), 'Mac beta 6 ZIP checksum');
  assert.ok(checksumText.includes('2e7159e04d42fa24dc2861ec47b5846026963ad463c909958c68c13e78da3d32'), 'Mac beta 3 SHA-256 inside disclosure');
  assert.ok(checksumText.includes('e7592c468f98eb0c02632e7ad7ecacd0e44a8488104f23ede4da3cb6c0d6770c'), 'Win beta 5 SHA-256 inside disclosure');

  await page.locator('#citation > summary').click();
  const citeSelect = page.locator('#cite-version');
  const citeTrigger = page.locator('.cite-version-dd .loci-dd-trigger');
  const citeCode = page.locator('#cite-bibtex');
  assert.ok(await citeCode.isHidden(), 'the citation is quiet until requested');
  assert.equal(await citeSelect.getAttribute('data-dd-enhanced'), 'true', 'citation selector uses custom dropdown');
  await page.locator('.citation-text summary').click();
  assert.ok(await citeCode.isVisible());
  assert.equal(await citeSelect.inputValue(), 'mac-177');
  assert.match(await citeCode.innerText(), /0\.2\.0-beta\.6 \(build 177/);
  await citeTrigger.click();
  await page.locator('#cite-version-menu [role="option"][data-value="store-177"]').click();
  assert.match(await citeCode.innerText(), /1\.0\.177\.0/);
  await citeTrigger.click();
  await page.locator('#cite-version-menu [role="option"][data-value="store-124"]').click();
  assert.match(await citeCode.innerText(), /1\.0\.124\.0/);
  await citeTrigger.click();
  await page.locator('#cite-version-menu [role="option"][data-value="win-116"]').click();
  assert.match(await citeCode.innerText(), /0\.2\.0-beta\.5/);
  await citeTrigger.click();
  await page.locator('#cite-version-menu [role="option"][data-value="mac-96"]').click();
  assert.match(await citeCode.innerText(), /0\.2\.0-beta\.3/);
}

async function exerciseFilms(page, urlPath, evidence) {
  await visit(page, urlPath);
  const videos = page.locator('video[data-tour-film]');
  assert.equal(await videos.count(), 2);
  for (let index = 0; index < 2; index++) {
    const video = videos.nth(index);
    await video.scrollIntoViewIfNeeded();
    const clip = page.locator('.clip').nth(index);
    assert.equal(await clip.getByRole('button').count(), 0);
    assert.ok(await video.evaluate(v => !v.controls && v.loop && v.playsInline && v.muted && v.preload === 'none'));
    await page.waitForFunction(i => {
      const node = document.querySelectorAll('video[data-tour-film]')[i];
      return !node.paused && node.currentTime > 0 && node.videoWidth > 0;
    }, index);
    const opener = clip.locator('a.open-image');
    assert.ok(await opener.locator('img').evaluate(img => img.naturalWidth > 1200));
    await opener.press('Enter');
    await page.waitForFunction(() => {
      const player = document.querySelector('#image-dialog[open] video');
      return player?.loop && player.muted && !player.controls && !player.paused && player.currentTime > 0;
    });
    assert.ok(await video.evaluate(v => v.paused), 'only the full-window player runs');
    assert.ok(await page.locator('#image-dialog').evaluate(d => d.clientWidth === innerWidth && d.clientHeight === innerHeight));
    await page.keyboard.press('Escape');
    await page.locator('#image-dialog').waitFor({state: 'hidden'});
    assert.equal(await page.locator('#image-dialog video').count(), 0);
    assert.ok(await opener.evaluate(a => a === document.activeElement));
    evidence.push({ urlPath, index });
  }
}

const specimenRoute = '**/media/specimen.json';
const displayZ = '#specimen-displayed-z';
const specimenCanvas = '#specimen-canvas';

async function manifestFrom(page) {
  const response = await page.request.get(new URL('media/specimen.json', base).href);
  assert.ok(response.ok());
  const manifest = await response.json();
  assert.equal(manifest.sections.length, 9);
  assert.equal(manifest.channels.length, 3);
  return manifest;
}

async function specimenReady(page, manifest) {
  await visit(page, 'examples.html#specimen');
  await page.locator('#specimen[data-specimen-state="ready"]').waitFor();
  await page.locator(specimenCanvas).waitFor();
  const slider = page.locator('#specimen-z');
  assert.equal(await slider.isEnabled(), true);
  assert.equal(await slider.getAttribute('max'), String(manifest.sections.length - 1));
  const initial = manifest.sections[manifest.initialSectionIndex];
  assert.equal((await page.locator(displayZ).innerText()).trim(), `Z${initial.zIndex}`);
  return slider;
}

async function pixels(page) {
  const png = await page.locator(specimenCanvas).evaluate(canvas => canvas.toDataURL());
  return createHash('sha256').update(png).digest('hex');
}

async function exerciseSpecimen(page, evidence) {
  const manifest = await manifestFrom(page);
  const slider = await specimenReady(page, manifest);
  const original = await pixels(page);
  const next = manifest.sections[manifest.initialSectionIndex + 1];
  await slider.press('ArrowRight');
  await page.waitForFunction(z => document.querySelector('#specimen-displayed-z').textContent.trim() === z, `Z${next.zIndex}`);
  const micrometres = Number((await page.locator('#specimen-displayed-um').innerText()).replace('µm', '').trim());
  assert.equal(micrometres, next.zUm);
  const full = await pixels(page);
  assert.notEqual(full, original);

  const channels = page.locator('#specimen-channels').getByRole('checkbox');
  for (let index = 0; index < manifest.channels.length; index++) {
    await channels.nth(index).press('Space');
    assert.equal(await channels.nth(index).isChecked(), false);
  }
  const allOff = await page.locator(specimenCanvas).evaluate(canvas => {
    const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    return data.every((byte, idx) => byte === (idx % 4 === 3 ? 255 : 0));
  });
  assert.ok(allOff, 'all channels off yields opaque black');
  await page.locator('#specimen-reset').click();
  assert.equal(await pixels(page), full);
  evidence.push({ z: next.zIndex, micrometres });
}

async function assertFallback(page, projection = false) {
  await page.locator('#specimen[data-specimen-state="fallback"]').waitFor();
  assert.equal(await page.locator('#specimen-z').isDisabled(), true);
  assert.equal(await page.locator(specimenCanvas).isVisible(), false);
  await page.waitForFunction(() => document.querySelector('#specimen-fallback').naturalWidth > 0);
  assert.equal((await page.locator(displayZ).innerText()).trim(), projection ? 'Z15–20' : 'Z16');
}

try {
  if (values.out) await mkdir(values.out, { recursive: true });

  for (const viewport of [NARROW, PHONE, TABLET, { width: 900, height: 900 }, { width: 1024, height: 900 }, DESKTOP]) {
    await check(`layout and modality plates ${viewport.width}`, { viewport }, async (page, evidence) => {
      await visit(page);
      await exerciseLayoutAndPlates(page, evidence);
    });
  }

  await check('margin grid moves only a few pixels', { viewport: DESKTOP }, async page => {
    await visit(page);
    const grid = page.locator('.page-grid');
    const plate = page.locator('.hero-plate img');
    const initial = await plate.boundingBox();
    assert.equal(await grid.evaluate(el => getComputedStyle(el).pointerEvents), 'none');
    for (const sign of [-1, 1]) {
      await page.mouse.move(sign < 0 ? 30 : 1410, sign < 0 ? 20 : 880);
      await twoFrames(page);
      const offset = await grid.evaluate(el => {
        const matrix = new DOMMatrix(el.style.transform);
        return [matrix.m41, matrix.m42];
      });
      assert.ok(offset.every(n => n * sign > 0 && Math.abs(n) <= 6));
    }
    assert.deepEqual(await plate.boundingBox(), initial);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await grid.waitFor({ state: 'detached' });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await grid.waitFor({ state: 'attached' });
    await page.mouse.move(100, 150);
    await twoFrames(page);
    await page.locator('html').dispatchEvent('pointerleave');
    assert.equal(await grid.evaluate(el => el.style.transform), '');
  });

  await check('plant orbit follows visibility and resumes automatically', { viewport: DESKTOP }, async page => {
    await visit(page, 'examples.html');
    const video = page.locator('.volume-orbit video');
    const jumpTo = selector => page.locator(selector).evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    assert.ok(await video.evaluate(v => v.paused && v.loop && v.muted && v.preload === 'none'));
    await jumpTo('.volume-orbit');
    await page.waitForFunction(() => {
      const v = document.querySelector('.volume-orbit video');
      return !v.paused && !v.hidden && v.videoWidth > 0 && v.currentTime > 0.2;
    });
    const turn = page.getByRole('slider', {name: 'Recorded camera position'});
    await turn.fill('43');
    await page.waitForFunction(() => {
      const v = document.querySelector('.volume-orbit video');
      return v.paused && Math.abs(v.currentTime / v.duration - 0.2) < 0.01;
    });
    await turn.press('ArrowRight');
    assert.equal(await turn.inputValue(), '44');
    await page.waitForFunction(() => !document.querySelector('.volume-orbit video').paused);
    await jumpTo('#modes');
    await page.waitForFunction(() => document.querySelector('.volume-orbit video').paused);
    const stoppedAt = await video.evaluate(v => v.currentTime);
    assert.equal(await page.locator('.volume-orbit button').count(), 0);
    assert.ok(await video.evaluate(v => !v.controls));
    await jumpTo('.volume-orbit');
    await page.waitForFunction(time => {
      const v = document.querySelector('.volume-orbit video');
      return !v.paused && !v.hidden && v.currentTime !== time;
    }, stoppedAt);
  });

  await check('reduced motion keeps the static plant poster', { viewport: PHONE, reducedMotion: 'reduce' }, async page => {
    await page.goto(base.href + '#engineering', {waitUntil: 'domcontentloaded'});
    await page.waitForURL('**/examples.html#engineering');
    const video = page.locator('.volume-orbit video');
    await page.locator('.volume-orbit').scrollIntoViewIfNeeded();
    assert.ok(await video.evaluate(v => v.paused && v.currentTime === 0 && v.hidden));
    assert.ok(await page.locator('.volume-orbit img').isVisible());
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.waitForFunction(() => {
      const v = document.querySelector('.volume-orbit video');
      return !v.paused && !v.hidden && v.currentTime > 0;
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction(() => {
      const v = document.querySelector('.volume-orbit video');
      return v.paused && v.hidden;
    });
  });

  await check('touch browsing keeps the background still', { viewport: PHONE, hasTouch: true }, async page => {
    await visit(page);
    await page.touchscreen.tap(20, 150);
    assert.equal(await page.locator('.page-grid').count(), 0);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.locator('.mobile-menu summary').tap();
    await page.locator('.mobile-menu a[href="#download"]').tap();
    await twoFrames(page);
    const heading = await page.locator('#download-heading').boundingBox();
    const header = await page.locator('.site-header').boundingBox();
    assert.ok(heading.y >= header.height && heading.y < PHONE.height, 'download title clears the sticky header');
    assert.ok(await page.locator('.lc-stage-shell').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  });

  await check('theme light default and persistence', { viewport: DESKTOP, colorScheme: 'dark', reducedMotion: 'reduce' }, async page => {
    await visit(page);
    await exerciseTheme(page);
  });

  await check('focus control tracks captured sections and opens the workbench', { viewport: { width: 375, height: 667 }, hasTouch: true }, async page => {
    await visit(page);
    const focus = page.locator('#wing-focus');
    await focus.waitFor();
    await focus.press('End');
    await page.waitForFunction(() => {
      const video = document.querySelector('#imaging video');
      return video.paused && !video.seeking && video.currentTime >= 100 / 30 && video.currentTime < 117 / 30;
    });
    assert.equal(await page.locator('.plane-no b').textContent(), '47');
    assert.equal(await page.locator('.optical-ticks i').count(), 39);
    assert.equal(await page.locator('.optical-ticks i:last-child').getAttribute('data-distance'), '0');
    await focus.press('Home');
    await page.waitForFunction(() => {
      const video = document.querySelector('#imaging video');
      return !video.seeking && video.currentTime < 16 / 30;
    });
    assert.equal(await page.locator('.plane-no b').textContent(), '09');
    await page.locator('.start-tour').click();
    await page.locator('.hero[data-inside]:not([data-cropped])').waitFor();
    await page.waitForFunction(() => !document.querySelector('#imaging video').paused);
    assert.ok(await page.locator('.tour-guide').evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
    assert.equal(await page.locator('.tour-screen video[src]').count(), 1);
  });

  await check('scrub the opening specimen, then click to expand', { viewport: DESKTOP }, async page => {
    await visit(page);
    const focus = page.locator('#wing-focus');
    await focus.waitFor();
    await focus.press('Home');
    const box = await page.locator('.lens-field').boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    const travel = await page.locator('.focus-strip').evaluate(el => Math.max(140, el.clientWidth * .82));
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + travel / 2, y + 2, { steps: 8 });
    await page.mouse.up();
    assert.equal(await focus.inputValue(), '28');
    await page.waitForFunction(() => {
      const v = document.querySelector('#imaging video');
      return v.paused && !v.seeking && Math.abs(v.currentTime * 30 - 58.5) < 1;
    });
    assert.equal(await page.locator('dialog[open]').count(), 0);
    assert.equal(await page.evaluate(() => scrollY), 0);
    await page.mouse.move(x, y);
    assert.equal(await focus.inputValue(), '28');
    await page.mouse.click(x, y);
    await page.locator('#image-dialog[open]').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#image-dialog[open]').waitFor({ state: 'detached' });
    assert.equal(await page.locator('.cover-actions a').count(), 1);
    assert.equal((await page.locator('.start-tour').innerText()).trim(), 'Scroll to explore');
    await page.locator('.try-nuclei').click();
    await page.locator('.probe').waitFor();
    assert.equal(new URL(page.url()).hash, '#nuclei');
  });

  await check('native Loci nuclei compare the same pixel across models', { viewport: PHONE, hasTouch: true }, async (page,evidence) => {
    await visit(page, '#nuclei');
    const field = page.locator('.nucleus-lab');
    const selector = field.getByRole('slider');
    const read = () => field.locator('tbody td').allTextContents();
    await selector.waitFor();
    assert.match(await field.innerText(), /In development/);
    assert.deepEqual(await read(), ['1,199','1,198','902.47','904.68']);
    const id = () => selector.getAttribute('aria-valuenow');
    assert.equal(await id(),'71');
    await field.locator('[data-view="compact"]').tap();
    assert.equal(await id(),'72');
    assert.deepEqual(await read(), ['1,199','1,198','902.47','904.68']);
    await field.locator('[data-view="image"]').tap();
    assert.deepEqual(await read(), ['1,199','1,198','902.47','904.68']);
    assert.ok(await field.locator('.nucleus-stage canvas').evaluate(canvas =>
      !canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data.some(x=>x)));
    const box = await selector.boundingBox();
    await page.touchscreen.tap(box.x+box.width*.57,box.y+box.height*.315);
    assert.deepEqual(await read(),['1,185','1,193','904.63','901.61']);
    await field.locator('[data-view="focus"]').tap();
    await field.locator('.probe-compare').tap();
    await field.locator('[data-field="24"][aria-pressed=true]').waitFor();
    assert.deepEqual(await read(),['1,055','208','478.40','425.88']);
    assert.equal(await id(),'101');
    assert.match(await field.locator('#probe-total').innerText(), /143 predicted/);
    await field.locator('[data-view="compact"]').tap();
    assert.equal(await id(),'103');
    assert.match(await field.locator('#probe-total').innerText(), /140 predicted/);
    await selector.press('End');
    assert.equal(await id(),'140');
    await selector.press('ArrowRight');
    assert.equal(await id(),'1');
    await selector.press('ArrowLeft');
    assert.equal(await id(),'140');
    await selector.press('Home');
    assert.equal(await id(),'1');
    await field.getByRole('button', {name:'Next nucleus'}).tap();
    assert.equal(await id(),'2');
    for (const model of ['focus','compact']) {
      await field.locator('[data-view="'+model+'"]').tap();
      await selector.press('Home');
      for(const [j,code] of ['24','01'].entries()) {
        await field.locator('[data-field="'+code+'"]').tap();
        await field.locator('[data-field="'+code+'"][aria-pressed=true]').waitFor();
        const total = model === 'focus' ? [143,108][j] : [140,106][j];
        const result = await selector.evaluate((probe, n) => {
          const entries = [];
          for(let i=0; i<n; i++) {
            probe.dispatchEvent(new KeyboardEvent('keydown',{key:i?'ArrowRight':'Home'}));
            entries.push([Number(probe.getAttribute('aria-valuenow')),...Array.from(
              document.querySelectorAll('.probe-result tbody td'), td=>td.textContent)]);
          }
          return entries;
        }, total);
        const records = await page.request.get(new URL('media/nuclei/'+code+'-'+model+'.json', base).href);
        const {objects} = await records.json();
        assert.equal(objects.length,total);
        const k = model === 'focus' ? 1 : 2;
        assert.deepEqual(result.map(row=>[row[0],row[k],row[k+2]]),
          objects.map(o=>[o.id,o.area.toLocaleString('en-US'),(o.sum/o.area).toFixed(2)]));
        evidence.push({code,model,verified:total});
      }
    }
  });

  await check('nuclei keep missing predictions distinct and keep the last verified field on failure',
    {viewport: DESKTOP, reducedMotion:'reduce'}, async page => {
      await visit(page,'#nuclei');
      const field = page.locator('.nucleus-lab');
      const probe = field.locator('.probe');
      await probe.waitFor();
      await field.locator('[data-field="24"]').click();
      await field.locator('[data-field="24"][aria-pressed=true]').waitFor();
      const box = await probe.boundingBox();
      // A one-pixel boundary in this cluster separates the two masks. Use
      // integer CSS coordinates so WebKit and Chrome hit pixel (250, 424).
      const x = Math.ceil(box.x + 250 / 696 * box.width);
      const y = Math.ceil(box.y + 424 / 520 * box.height);
      assert.equal(Math.floor((x - box.x) * 696 / box.width), 250);
      assert.equal(Math.floor((y - box.y) * 520 / box.height), 424);
      await page.mouse.click(x, y);
      assert.deepEqual(await field.locator('tbody td').allTextContents(), ['1,055','—','478.40','—']);
      await field.locator('[data-view="compact"]').click();
      assert.equal(await probe.getAttribute('aria-valuetext'), 'No prediction here');
      assert.match(await field.locator('#probe-total').innerText(), /No outline here/);
      const other = await page.request.get(new URL('media/nuclei/01-compact.json', base).href);
      await page.route('**/nuclei/24-compact.json', route => route.fulfill({response:other}));
      await page.reload({waitUntil:'domcontentloaded'});
      // Scroll restoration on reload can precede layout of the sections above.
      // Enter the lazy field again before testing the replacement response.
      await field.locator('.nucleus-stage').scrollIntoViewIfNeeded();
      await probe.waitFor();
      await field.locator('[data-field="24"]').click();
      await field.locator('.probe-error:visible').waitFor();
      assert.equal(await field.locator('[data-field="01"]').getAttribute('aria-pressed'),'true');
      assert.deepEqual(await field.locator('tbody td').allTextContents(),['1,199','1,198','902.47','904.68']);
      assert.ok(await field.locator('.nucleus-stage img').evaluate(img=>img.src.endsWith('/01-input.png')));
    });

  await check('guided replay matches narration, pointer, pause and frame across fullscreen', {viewport: DESKTOP}, async(page,evidence)=>{
    await visit(page,'#automation');
    const viewer = page.locator('.replay');
    const video = viewer.locator('video');
    await page.waitForFunction(()=>document.querySelector('.replay video').currentTime>0);
    await viewer.locator('.replay-state').click();
    assert.ok(await video.evaluate(v=>v.paused));
    const times = await page.locator('.replay-transcript li').evaluateAll(items =>
      items.map(el=>({ms:Number(el.dataset.ms),channel:el.dataset.channel,title:el.querySelector('strong').textContent,
        point:el.dataset.focus?.split(' ').map(Number),actor:el.querySelector('.transcript-author').textContent})));
    assert.ok(times.length>=6);
    assert.deepEqual(times.filter(cue => cue.channel).map(cue => cue.channel), ['membrane','actin','dna']);
    const seek = async index => {
      const cue=times[index];
      await viewer.locator('.replay-scrub input').evaluate((range,ms)=>{
        range.value=ms;
        range.dispatchEvent(new Event('input'));
      },cue.ms);
      await page.waitForFunction(ms=>{
        const v=document.querySelector('.replay video');
        return v.paused && !v.seeking && Math.abs(v.currentTime*1000-ms)<45;
      },cue.ms);
      assert.equal(await viewer.locator('.replay-line h3').textContent(),cue.title);
      assert.equal(await viewer.locator('.replay-byline strong').textContent(),cue.actor);
      if(cue.point?.length!==2) return;
      const box=await video.boundingBox();
      const pin=await viewer.locator('.guide-ring').boundingBox();
      assert.ok(pin.width>4 && pin.height>4);
      near(pin.x+pin.width/2,box.x+box.width*cue.point[0],'guide X');
      near(pin.y+pin.height/2,box.y+box.height*cue.point[1],'guide Y');
      if (cue.channel) {
        // Check the actual recorded colour chip. A correct clock and caption
        // alone do not guarantee the new channel has appeared in the frame.
        const rgb = await video.evaluate((v, [x, y]) => {
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 5;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(v, Math.round(x*v.videoWidth)-2, Math.round(y*v.videoHeight)-2, 5, 5, 0, 0, 5, 5);
          const data = ctx.getImageData(0, 0, 5, 5).data;
          const sum = [0,0,0];
          for (let i=0; i<data.length; i+=4) for(let c=0; c<3; c++) sum[c] += data[i+c];
          return sum.map(value => Math.round(value/25));
        }, cue.point);
        const component = {membrane:0, actin:1, dna:2}[cue.channel];
        assert.ok(rgb[component] >= 85 && rgb[component] > Math.max(...rgb.filter((_,i) => i!==component)),
          cue.channel + ' control at ' + cue.ms + ' ms, RGB ' + rgb);
        evidence.push({channel:cue.channel, ms:cue.ms, rgb});
      }
    };
    for(let i=0; i<times.length; i++) await seek(i);
    const last=times.at(-1);
    await viewer.locator('.replay-screen').click();
    await page.locator('.replay-modal[open] .replay').waitFor();
    await twoFrames(page);
    assert.ok(await video.evaluate((v,t)=>v.paused && Math.abs(v.currentTime*1000-t)<45,last.ms));
    await page.keyboard.press('Escape');
    await page.locator('.replay-host .replay').waitFor();
    assert.ok(await viewer.locator('.replay-screen').evaluate(el=>document.activeElement===el));
    await viewer.locator('.replay-guide').click();
    assert.ok(await viewer.locator('.guide-ring').isHidden());
    await viewer.locator('.replay-reset').click();
    await page.waitForFunction(()=>{const v=document.querySelector('.replay video');return !v.paused && v.currentTime<1.5});
    evidence.push({cues:times.length});
  });

  await check('guided replay stays manual with reduced motion, including on touch', {viewport:PHONE,hasTouch:true,reducedMotion:'reduce'}, async page=>{
    await visit(page,'#automation');
    const viewer=page.locator('.replay');
    const video=viewer.locator('video');
    assert.ok(await video.evaluate(v=>v.paused && !v.getAttribute('src')));
    await viewer.locator('.replay-chapters button').last().tap();
    await page.waitForFunction(()=>{const v=document.querySelector('.replay video');return v.paused && v.currentTime>0 && !v.seeking});
    assert.equal(await viewer.locator('.replay-chapters button').last().getAttribute('aria-current'),'step');
    assert.ok(await viewer.evaluate(el=>el.getAnimations({subtree:true}).length===0));
    await viewer.locator('.replay-scrub input').press('ArrowLeft');
    assert.equal(await video.evaluate(el=>el.paused),true);
    await viewer.locator('.replay-state').tap();
    await page.waitForFunction(()=>!document.querySelector('.replay video').paused);
    await viewer.locator('.replay-state').tap();
    assert.ok(await video.evaluate(el=>el.paused));
  });

  await check('example request opens the transcript and returns to the chosen step',
    { viewport: PHONE, hasTouch: true, reducedMotion: 'reduce' }, async page => {
      await visit(page, '#automation');
      const request = page.locator('.show-request');
      const notes = page.locator('#recorded-steps');
      const clip = page.locator('.replay video');
      await request.tap();
      await notes.locator('blockquote').waitFor();
      assert.ok(await notes.evaluate(d => d.open));
      assert.equal(await clip.getAttribute('src'), null);
      await notes.locator('summary').click();
      assert.ok(await notes.evaluate(d => !d.open));
      await request.focus();
      await request.press('Enter');
      await notes.locator('blockquote').waitFor();
      const item = notes.locator('li[data-channel="actin"]');
      const title = await item.locator('strong').textContent();
      await item.locator('button').press('Enter');
      await page.waitForFunction(() => {
        const v = document.querySelector('.replay video');
        return v.paused && !v.seeking && v.readyState >= 2;
      });
      assert.equal(await page.locator('.replay-line h3').textContent(), title);
      assert.ok(await page.locator('.replay-state').evaluate(el => document.activeElement === el));
    });

  await check('first transcript jump works when the server ignores byte ranges',
    { viewport: PHONE, hasTouch: true, reducedMotion: 'reduce' }, async page => {
      const url = new URL('media/motion/session.mp4', base).href;
      const recording = await page.request.get(url);
      assert.equal(recording.status(), 200);
      const body = await recording.body();
      // Respond with the complete MP4, even for a browser's Range request.
      await page.route(url, route => route.fulfill({ status: 200, contentType: 'video/mp4', body }));
      await visit(page, '#automation');
      await page.locator('.show-request').tap();
      const cue = page.locator('.replay-transcript li[data-channel="dna"]');
      const ms = Number(await cue.getAttribute('data-ms'));
      const title = await cue.locator('strong').textContent();
      await cue.locator('.replay-jump').tap();
      await page.waitForFunction(ms => {
        const v = document.querySelector('.replay video');
        return v.readyState >= 2 && v.paused && !v.seeking && Math.abs(v.currentTime * 1000 - ms) < 45;
      }, ms);
      assert.equal(await page.locator('.replay-line h3').textContent(), title);
      assert.ok(await page.locator('.replay .guide-ring').isVisible());
    });

  await check('magnified steps keep the guide on target without shifting the controls',
    { viewport: NARROW, reducedMotion: 'reduce', hasTouch: true }, async (page, evidence) => {
      await visit(page, '#automation');
      const viewer = page.locator('.replay');
      const notes = page.locator('.replay-notes');
      const video = viewer.locator('video');
      await viewer.locator('.replay-zoom').tap();
      const events = await notes.locator('li').evaluateAll(items => items.map(item => ({
        point: item.dataset.focus ? item.dataset.focus.split(' ').map(Number) : null,
        ms: Number(item.dataset.ms),
      })));
      const cue = events.findIndex(item => item.point && item.point[0] > .65);
      assert.ok(cue >= 0);
      await notes.locator('summary').tap();
      await notes.locator('.replay-jump').nth(cue).tap();
      await page.waitForFunction(ms => {
        const v = document.querySelector('.replay video');
        return v.paused && v.readyState >= 2 && !v.seeking && Math.abs(v.currentTime * 1000 - ms) < 45;
      }, events[cue].ms);
      const verify = async (point) => {
        await twoFrames(page);
        const screen = await viewer.locator('.replay-screen').boundingBox();
        const frame = await video.boundingBox();
        const pin = await viewer.locator('.guide-ring').boundingBox();
        assert.ok(frame.width > screen.width * 1.5);
        near(pin.x + pin.width / 2, frame.x + frame.width * point[0], 'magnified X');
        near(pin.y + pin.height / 2, frame.y + frame.height * point[1], 'magnified Y');
        assert.ok(pin.x + pin.width / 2 >= screen.x && pin.x + pin.width / 2 <= screen.x + screen.width);
        assert.ok(pin.y + pin.height / 2 >= screen.y && pin.y + pin.height / 2 <= screen.y + screen.height);
        assert.equal(await viewer.evaluate(el => el.getAnimations({subtree:true}).length), 0);
      };
      await verify(events[cue].point);
      await viewer.locator('.replay-screen').tap();
      await page.locator('.replay-modal[open] .replay').waitFor();
      await verify(events[cue].point);
      await page.locator('.replay-close').tap();
      await page.locator('.replay-host .replay').waitFor();
      await verify(events[cue].point);
      const extents = await viewer.evaluate((el, times) => {
        const range = el.querySelector('.replay-scrub input');
        return times.map(ms => {
          range.value = ms;
          range.dispatchEvent(new Event('input'));
          return [el.clientHeight, el.querySelector('.replay-nav').offsetTop, el.scrollWidth - el.clientWidth];
        });
      }, events.map(item => item.ms));
      for (const [height, top, overflow] of extents) {
        near(height, extents[0][0], 'narration height');
        near(top, extents[0][1], 'step navigation');
        assert.ok(overflow <= 1);
      }
      evidence.push({ cue, measure: extents[0], steps: events.length });
    });

  await check('a mismatched movie retains the transcript and hides the pointer',
    { viewport: DESKTOP }, async page => {
      await visit(page, '#automation');
      const screen = page.locator('.replay-screen');
      await page.waitForFunction(() => document.querySelector('.replay video').currentTime > 0);
      await screen.locator('video').evaluate(v => { v.src = 'media/motion/wing.mp4'; v.load(); });
      await page.locator('.replay-error:visible').waitFor();
      assert.ok(await screen.locator('.guide-ring').isHidden());
      assert.ok(await screen.locator('video').evaluate(v => v.paused && getComputedStyle(v).opacity === '0'));
      await page.locator('.replay-notes summary').click();
      assert.ok(await page.locator('.replay-transcript li strong').first().isVisible());
      assert.ok(await page.locator('.replay-jump').first().isDisabled());
    });

  await check('the four-panel print opens at full size and contains four native images',
    { viewport: PHONE, hasTouch: true, reducedMotion: 'reduce' }, async page => {
      await visit(page, '#agent-results');
      const sheet = page.locator('.colony-sheet');
      await sheet.locator('img').evaluate(image => image.decode());
      const url = await sheet.locator('[download]').getAttribute('href');
      const file = await page.request.get(new URL(url, base).href);
      assert.ok(file.ok());
      const svg = await file.text();
      const meta = await page.evaluate(async markup => {
        const artwork = new DOMParser().parseFromString(markup, 'image/svg+xml');
        const panels = [...artwork.querySelectorAll('image')];
        const images = await Promise.all(panels.map(async element => {
          const img = new Image();
          img.src = element.getAttribute('xlink:href');
          await img.decode();
          return [img.naturalWidth, img.naturalHeight];
        }));
        const line = artwork.getElementById('calibration').querySelector('path');
        const length = Number(line.getAttribute('d').split('h')[1]);
        const pitch = .1083333;
        return {
          width: artwork.documentElement.getAttribute('width'), images,
          captions: artwork.querySelectorAll('text').length,
          bar: length * images[0][0] / Number(panels[0].getAttribute('width')) * pitch,
        };
      }, svg);
      assert.equal(meta.width, '89mm');
      assert.deepEqual(meta.images, Array(4).fill([924,624]));
      assert.equal(meta.captions, 9);
      assert.ok(Math.abs(meta.bar - 10) < .0001);
      await sheet.locator('a.open-image').tap();
      await page.waitForFunction(() => {
        const image = document.querySelector('#image-dialog[open] img');
        return image?.naturalWidth === 2103 && image.naturalHeight === 1744;
      });
      await page.keyboard.press('Escape');
      await page.locator('#image-dialog[open]').waitFor({state: 'detached'});
    });

  await check('measured points land at the same centre in all four figure panels',
    {viewport: PHONE, hasTouch: true, reducedMotion: 'reduce'}, async (page, evidence) => {
      await visit(page, '#agent-results');
      const study = page.locator('#agent-results');
      const chart = study.locator('.colony-chart svg[role="slider"]');
      await chart.waitFor();
      await study.locator('.colony-sheet img').evaluate(img => img.decode());
      await study.locator('.colony-locations[data-outlines]').waitFor();
      const axes = await chart.locator('text.unit').evaluateAll(nodes =>
        nodes.map(t => [t.textContent, Number(t.getAttribute('y'))]));
      assert.deepEqual(axes, [['Mean β-actin signal (a.u.)',14],['Mask area (µm²)',236]]);
      const download = await study.locator('a[href*="colony-measurements.json"]').getAttribute('href');
      const response = await page.request.get(new URL(download, base).href);
      assert.ok(response.ok());
      const source = await response.json();
      const rows = [...source.rows].sort((a,b) => a.area - b.area || a.mean - b.mean || a.label - b.label);
      assert.equal(rows.length, 39);
      const highest = rows.reduce((a,b) => a.mean > b.mean ? a : b);
      assert.equal(highest.label, 7);
      assert.equal(await chart.locator('circle[data-active]').getAttribute('data-label'), String(highest.label));
      const ending = await page.locator('.replay-transcript li').nth(-2).textContent();
      assert.ok(ending.includes('Mask ' + highest.label) && ending.includes(highest.mean.toFixed(2)) &&
        ending.includes(highest.area.toFixed(2)));
      assert.equal(await study.locator('circle[data-x]').count(), rows.length);
      const results = await chart.evaluate((svg, n) => {
        const lab = svg.closest('article');
        const frame = lab.querySelector('.colony-sheet img').getBoundingClientRect();
        const rings = [...lab.querySelectorAll('.colony-locations circle:not(.halo)')];
        const values = [];
        for (let i=0; i<n; ++i) {
          svg.dispatchEvent(new KeyboardEvent('keydown', { key: i ? 'ArrowRight' : 'Home' }));
          const pt = svg.querySelector('circle[data-active]');
          values.push({
            cx: pt.cx.baseVal.value, cy: pt.cy.baseVal.value,
            value: svg.getAttribute('aria-valuenow'),
            label: pt.dataset.label,
            measurement: lab.querySelector('output').textContent,
            edge: pt.dataset.edge === '1',
            paths: [...lab.querySelectorAll('.colony-paths path:not(.halo)')].map(p => p.getAttribute('d')),
            positions: rings.map(el => {
              const box = el.getBoundingClientRect();
              return [(box.left + box.width/2 - frame.left) * 890 / frame.width,
                (box.top + box.height/2 - frame.top) * 739 / frame.height];
            }),
          });
        }
        return values;
      }, rows.length);
      const regions = await page.request.get(new URL('media/motion/colony-outlines.json',base).href);
      const {width,height,regions:shapes} = await regions.json();
      assert.deepEqual([width,height,shapes.length],[924,624,rows.length]);
      assert.equal(rows.filter(r=>r.edge).length,20);
      assert.equal(rows[19].area.toFixed(2),'176.73');
      assert.equal(rows.filter(r=>!r.edge)[9].area.toFixed(2),'197.34');
      for (const [i,row] of rows.entries()) {
        assert.equal(results[i].edge,row.edge);
        const shape = shapes[row.label-1];
        assert.equal(shape.label,row.label);
        assert.equal(shape.pixels,row.pixels);
        assert.ok(Math.abs(row.pixels * source.pixel_pitch_um ** 2 - row.area) < .00001);
        assert.ok(Math.abs(row.sum / row.pixels - row.mean) < .00001);
        assert.deepEqual(results[i].paths, Array(4).fill(shape.path));
        const {cx, cy, value, label, measurement, positions} = results[i];
        // The scatter uses linear axes in viewBox units.
        const expectedX = 49 + (row.area - 0) * 367 / (400 - 0);
        const expectedY = 187 - (row.mean - 500) * 148 / (900 - 500);
        assert.ok(Math.abs(cx - expectedX) < .001 && Math.abs(cy - expectedY) < .001);
        assert.equal(value, String(i+1));
        assert.equal(label, String(row.label));
        assert.ok(measurement.includes(row.area.toFixed(2) + ' µm²'));
        assert.ok(measurement.includes(row.mean.toFixed(2)));
        assert.equal(positions.length, 4);
        for (const [j,[x,y]] of positions.entries()) {
          // The SVG is 89 mm, displayed as 890 px. Its two 43.5 mm columns
          // have a 2 mm gutter. The panel headers are each 12 pt tall.
          const pitch = 435 / 924;
          const left = j%2 ? 455 : 0;
          const top = 12 * 254 / 72 + (j>=2 ? 624 * pitch + 12 * 254 / 72 + 20 : 0);
          near(x, left + row.x * pitch, 'registered X');
          near(y, top + row.y * pitch, 'registered Y');
        }
      }
      await chart.scrollIntoViewIfNeeded();
      const first = await chart.locator('circle[data-label]').first().boundingBox();
      await page.touchscreen.tap(first.x+first.width/2,first.y+first.height/2);
      assert.equal(await chart.getAttribute('aria-valuenow'),'1');
      await study.locator('[data-point="1"]').tap();
      assert.equal(await chart.getAttribute('aria-valuenow'),'2');
      await chart.press('End');
      assert.equal(await chart.getAttribute('aria-valuenow'),String(rows.length));
      await chart.press('ArrowLeft');
      assert.equal(await chart.getAttribute('aria-valuenow'),String(rows.length-1));
      evidence.push({ points: rows.length, centres: 4 * rows.length });
    });

  await check('hovering a printed panel finds its mask on the plot',
    {viewport: DESKTOP, reducedMotion: 'reduce'}, async page => {
      await visit(page, '#agent-results');
      const study = page.locator('#agent-results');
      await study.locator('.colony-locations[data-outlines]').waitFor();
      await study.locator('.colony-sheet img').evaluate(img => img.decode());
      const current = study.locator('circle[data-active]');
      for (const [i, [label,x,y]] of [[12,543,210],[13,411,213],[19,386,356],[25,159,448]].entries()) {
        const p = await study.locator('.colony-paths g').nth(i).evaluate((g,[px,py]) => {
          const pos = new DOMPoint(px,py).matrixTransform(g.getScreenCTM());
          return [pos.x,pos.y];
        },[x,y]);
        await page.mouse.move(...p);
        assert.equal(await current.getAttribute('data-label'),String(label));
      }
    });

  await check('the plot retains its centroids if the contour file is missing',
    {viewport: DESKTOP, reducedMotion: 'reduce'}, async page => {
      const study = page.locator('#agent-results');
      const chart = study.locator('.colony-chart svg[role="slider"]');
      const current = study.locator('circle[data-active]');
      const unexpected = [];
      page.on('console', message => {
        if (message.type() === 'error' && !(message.location().url.endsWith('/colony-outlines.json') &&
            /404/.test(message.text()))) unexpected.push(message.text());
      });
      await page.route('**/colony-outlines.json', route => route.fulfill({status:404}));
      const denied = page.waitForResponse('**/colony-outlines.json');
      await visit(page, '#agent-results');
      await chart.scrollIntoViewIfNeeded();
      assert.equal((await denied).status(),404);
      await chart.press('Home');
      const first = await current.getAttribute('data-label');
      await chart.press('ArrowRight');
      assert.notEqual(await current.getAttribute('data-label'),first);
      assert.equal(await study.locator('.colony-centres circle:not(.halo):visible').count(),4);
      assert.equal(await study.locator('.colony-locations').getAttribute('data-outlines'),null);
      assert.deepEqual(unexpected,[]);
    }, {expectedResourceFailures: true});

  await check('scrolling into an opening disclosure keeps the video in view in landscape',
    {viewport: {width:844,height:390}, hasTouch:true, isMobile:true}, async (page,evidence) => {
      await visit(page,'#automation');
      const details = page.locator('#agent-matches');
      await details.locator('summary').evaluate(el => el.scrollIntoView({block:'center'}));
      // Stop on the first frame. The next section is still visible at this point
      // and the browser could choose it as the scroll anchor during expansion.
      await details.evaluate(el => {
        el.querySelector('summary').click();
        const opening = el.getAnimations()[0];
        opening.pause();
        opening.currentTime = 0;
      });
      await twoFrames(page);
      const screen = details.locator('.session-screen');
      await screen.scrollIntoViewIfNeeded();
      await twoFrames(page);
      const before = await screen.boundingBox();
      assert.ok(before.y < 390 && before.y + before.height > 0);
      await details.evaluate(async el => {
        const opening = el.getAnimations()[0];
        opening.play();
        await opening.finished;
      });
      await twoFrames(page);
      const after = await screen.boundingBox();
      near(after.y, before.y, 'video position during expansion');
      await page.waitForFunction(() => document.querySelector('.session-screen video').currentTime > .15);
      evidence.push({before,after});
    });

  await check('agent trace follows recorded calls and operator handoff', { viewport: DESKTOP }, async page => {
    await visit(page, '#automation');
    const session = page.locator('.agent-session');
    await page.locator("#agent-matches > summary").click();
    await session.scrollIntoViewIfNeeded();
    const video = session.locator('video');
    await page.waitForFunction(() => document.querySelector('.agent-session video').currentTime > 0);
    assert.equal(await video.getAttribute('data-src'), 'media/motion/agent.mp4');
    const trace = await page.evaluate(async () => (await fetch('media/motion/agent.json')).json());
    const times = await session.locator('[data-at]').evaluateAll(items => items.map(el => Number(el.dataset.at)));
    assert.deepEqual(times.slice(0, 5), [
      trace.calls[0].start_ms, trace.calls[1].start_ms, trace.calls[2].start_ms, trace.calls[4].start_ms, trace.calls[4].end_ms,
    ]);
    assert.deepEqual(times.slice(5), trace.manual.slice(0, 5).map(row => row.at_ms));
    assert.ok(await video.evaluate((el, ms) => Math.abs(el.duration * 1000 - ms) < 40, trace.clip_duration_ms));
    await page.waitForFunction(() => document.querySelector('.session-log li[data-at="2446"].is-current, .session-log li[data-at="2446"].is-past'));
    await page.waitForFunction(() => {
      const step = document.querySelector('.session-log li.is-current');
      if (!step) return false;
      const i = [...step.parentNode.children].indexOf(step);
      return document.querySelector('.session-bridge .signal').getAttribute('href') === '#call-path-' + i;
    });
    await session.locator('[data-jump="12700"]').click();
    await page.waitForFunction(() => {
      const video = document.querySelector('.session-screen video');
      return !video.paused && !video.seeking && video.currentTime >= 12.7;
    });
    await session.locator('[data-jump="12700"][aria-current="step"]').waitFor();
    assert.equal(await session.locator('.session-header strong').innerText(), 'Researcher');
    await session.locator('[data-jump="4750"]').click();
    await session.locator('[data-jump="4750"][aria-current="step"]').waitFor();
    assert.equal(await session.locator('.session-header strong').innerText(), 'Agent');
    await session.locator('.session-screen').click();
    await page.waitForFunction(() => document.querySelector('dialog video')?.currentTime > 0);
    assert.ok(await video.evaluate(el => el.paused));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.session-screen video').paused);
  });


  await check('fast wheel bursts stop at individual features', { viewport: DESKTOP }, async page => {
    await visit(page);
    const tour = page.locator('.tour-track[data-follow]');
    await tour.waitFor();
    const expectStop = async id => {
      await page.locator('#' + id + ':visible').waitFor();
      await page.waitForFunction(() => {
        const track = document.querySelector('.tour-track');
        const pin = parseFloat(track.style.getPropertyValue('--pin'));
        return Math.abs(track.querySelector('.workbench-tour').getBoundingClientRect().top - pin) <= 1 &&
          !track.closest('.hero').hasAttribute('data-cropped');
      });
    };
    const flick = async dy => {
      // A single wheel gesture contains multiple events, including momentum.
      await page.evaluate(delta => {
        const element = document.querySelector('.tour-screen');
        for (const k of [1, 0.8, 0.65, 0.4, 0.2, 0.05]) {
          const event = new WheelEvent('wheel', {deltaY: delta * k, bubbles: true, cancelable: true});
          if (element.dispatchEvent(event)) throw new Error('A momentum event escaped the stop');
        }
      }, dy);
    };
    for (const id of ['imaging', 'measurements', 'volumes', 'spatial', 'analysis', 'kinetics']) {
      await flick(1500);
      await expectStop(id);
      await page.waitForTimeout(220); // New gesture after the momentum tail
    }
    await flick(-1500);
    await expectStop('analysis');
    await page.locator('#choose-kinetics').click();
    await expectStop('kinetics');
    await page.mouse.wheel(0, 780);
    await page.waitForFunction(() => document.querySelector('.workbench-tour').getBoundingClientRect().top < 0);
    await page.goto(base.href + '#volumes');
    await expectStop('volumes');
    await page.locator('.tour-guide a').click();
    assert.equal(new URL(page.url()).hash, '#automation');
  });

  await check('a light wheel notch advances once even with a pending poster', { viewport: DESKTOP }, async page => {
    let release;
    const held = new Promise(resolve => { release = resolve; });
    await page.route('**/motion/preview/linked.webp', async route => {
      await held;
      await route.continue();
    });
    await visit(page);
    const tick = async dy => page.evaluate(deltaY => {
      window.dispatchEvent(new WheelEvent('wheel', { deltaY, cancelable: true }));
      return document.querySelector('.tour-choices [aria-selected=true]').hash;
    }, dy);
    try {
      assert.equal(await tick(3), '#imaging');
      await page.waitForTimeout(140);
      assert.equal(await tick(3), '#measurements');
      assert.equal(await page.locator('.hero[data-cropped]').count(), 0);
      assert.equal(await page.locator('#measurements img').evaluate(img => img.complete), false);
    } finally {
      release();
    }
    await page.locator('#measurements img').evaluate(img => img.decode());
    await page.waitForTimeout(135);
    assert.equal(await tick(3), '#volumes');
    assert.equal(await tick(-3), '#measurements');
    await twoFrames(page);
    assert.equal(await page.locator('.tour-index').innerText(), '02');
    assert.equal(await page.locator('.tour-view:visible').count(), 1);
    await page.getByRole('button', {name: 'Previous feature'}).click();
    assert.equal(await page.locator('.tour-view:visible').getAttribute('id'), 'imaging');
    assert.ok(await page.locator('[data-stop="-1"]').isDisabled());
    await page.getByRole('button', {name: 'Next feature'}).click();
    assert.equal(await page.locator('.tour-view:visible').getAttribute('id'), 'measurements');
  });

  await check('header download jumps past the tour and returns to the cover', { viewport: PHONE, hasTouch: true }, async page => {
    await visit(page);
    await page.locator('.nav-download').tap();
    const back = page.locator('.over-download .to-cover');
    await back.waitFor();
    await twoFrames(page);
    const bar = await page.locator('.site-header').boundingBox();
    const section = await page.locator('#download').boundingBox();
    const title = await page.locator('#download-heading').boundingBox();
    assert.ok(section.y <= bar.height + PIXEL && title.y >= bar.height && title.y < PHONE.height / 2);
    await page.locator('#builds > summary').tap();
    await page.locator('#builds[open]').waitFor();
    await back.tap();
    await page.waitForFunction(() => scrollY < 1 && document.querySelector('.hero[data-cropped]'));
    await page.locator('.start-tour').tap();
    await page.locator('.hero[data-inside]:not([data-cropped])').waitFor();
    await page.locator('[data-stop="1"]').tap();
    assert.equal(await page.locator('.tour-view:visible').getAttribute('id'), 'measurements');
  });

  await check('download controls, panel reversal and support link', { viewport: PHONE }, async page => {
    await visit(page, '#download');
    await page.locator('.over-download .to-cover').waitFor();
    const platforms = page.locator('.download-actions .platform');
    assert.match(await platforms.first().getAttribute('href'), /beta\.6-darwin-arm64\.zip$/);
    assert.equal(await platforms.last().getAttribute('href'), 'https://apps.microsoft.com/detail/9N9HLLK187WN');
    const rows = page.locator('.download-row');
    assert.equal(await rows.count(), 5);
    for (const item of await rows.all()) {
      const summary = item.locator(':scope > summary');
      const opened = () => item.evaluate(el => el.open);
      await summary.press('Enter');
      assert.ok(await opened());
      await summary.press('Enter');
      await page.waitForFunction(el => !el.open, await item.elementHandle());
      await summary.click();
      await item.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
      assert.ok(await opened());
      assert.ok(await item.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      await summary.click();
      await page.waitForFunction(el => !el.open, await item.elementHandle());
    }
    assert.equal(await page.locator('#capture-credits').getAttribute('href'), 'media/credits.html');
    assert.equal(await page.locator('footer .ko-fi').getAttribute('href'), 'https://ko-fi.com/lociimaging');
  });


  await check('Model Zoo families, variants, list and direct links', { viewport: PHONE }, async page => {
    await visit(page, 'models.html#micro-sam-vit-t-lm');
    const family = page.locator('.model-family:has(#micro-sam-vit-t-lm)');
    const picker = family.locator('select');
    const pickerTrigger = family.locator('.model-picker .loci-dd-trigger');
    assert.equal(await picker.getAttribute('data-dd-enhanced'), 'true');
    assert.equal(await picker.inputValue(), 'micro-sam-vit-t-lm');
    assert.equal(await picker.locator('option').count(), 6);
    await pickerTrigger.click();
    await family.locator('.model-picker [role="option"][data-value="micro-sam-vit-l-em-organelles"]').click();
    const chosen = family.locator('.model-entry:visible');
    assert.equal(await chosen.getAttribute('id'), 'micro-sam-vit-l-em-organelles');
    await chosen.locator('a.open-image').click();
    await page.locator('.dialog-variant-dd .loci-dd-trigger').click();
    await page.locator('#dialog-variant-menu [role="option"][data-value="micro-sam-vit-b-lm"]').click();
    await page.locator('dialog[open] img[src*="/micro-sam-vit-b-lm/"]').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#image-dialog').waitFor({ state: 'hidden' });
    assert.equal(await chosen.getAttribute('id'), 'micro-sam-vit-b-lm');
    assert.equal(new URL(page.url()).hash, '#micro-sam-vit-b-lm');
    await page.locator('[data-layout="list"]').first().click();
    await page.locator('#model-directory[data-layout="list"]').waitFor();
    await page.reload({waitUntil: 'domcontentloaded'});
    await page.locator('#model-directory[data-layout="list"]').waitFor();
    assert.equal(await picker.inputValue(), 'micro-sam-vit-b-lm');
    await page.locator('button[data-layout="grid"]').click();
    await page.locator('#model-directory[data-layout="grid"]').waitFor();
  });

  await check('Model Zoo compares registered images and keeps the split across weights', { viewport: PHONE, hasTouch: true }, async page => {
    await visit(page, 'models.html');
    await page.locator('#cellpose-sam-v2 .open-image').tap();
    const dialog = page.locator('dialog[open]');
    await dialog.locator('.compare-pair').tap();
    const slider = dialog.locator('.pair-split input');
    await slider.waitFor();
    await slider.press('ArrowRight');
    assert.equal(await slider.inputValue(), '51');
    const checkPair = async id => {
      await dialog.locator('.pair-split img[src*="/' + id + '/original.webp"]').waitFor();
      const layers = await dialog.locator('.pair-split img').evaluateAll(frames => frames.map(el => [
        el.getAttribute('src'), el.naturalWidth, el.naturalHeight, el.clientWidth, el.clientHeight,
      ]));
      assert.deepEqual(layers.map(r => r[0]), ['overlay', 'original'].map(name => 'media/zoo/' + id + '/' + name + '.webp'));
      assert.deepEqual(layers[0].slice(1), layers[1].slice(1));
      const [, w, h, x, y] = layers[0];
      assert.ok(x > 0 && y > 0 && Math.abs(x * h / w - y) <= 1);
      assert.ok((await dialog.locator('.pair-line svg').boundingBox()).width >= 34);
      assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    };
    await checkPair('cellpose-sam-v2');
    await dialog.locator('.dialog-variant-dd .loci-dd-trigger').tap();
    await dialog.locator('#dialog-variant-menu [role="option"][data-value="cellpose-sam"]').tap();
    await checkPair('cellpose-sam');
    assert.equal(await slider.inputValue(), '51');
    await dialog.locator('.zoom-image').tap();
    assert.equal(await dialog.locator('.pair-split img').count(), 0);
    assert.equal(await dialog.locator('.compare-pair').getAttribute('aria-pressed'), 'false');
    await dialog.locator('.close-image').tap();
    await dialog.waitFor({state: 'hidden'});
    await page.getByLabel('Find a model').fill('plantseg-ovules-ds1x');
    await page.locator('#plantseg-ovules-ds1x .open-image').tap();
    await dialog.waitFor();
    assert.ok(await dialog.locator('.compare-pair').isHidden());
    assert.ok(await dialog.locator('.switch-pair').isHidden());
  });

  await check('Model Zoo opens the requested input before its overlay arrives', { viewport: PHONE, hasTouch: true }, async page => {
    const id = 'deepprofiler-cell-painting-v1';
    let release;
    const held = new Promise(resolve => { release = resolve; });
    await page.route('**/' + id + '/overlay.webp', async route => {
      await held;
      await route.continue();
    });
    await visit(page, 'models.html');
    await page.getByLabel('Find a model').fill('DeepProfiler');
    const card = page.locator('#' + id);
    const button = card.locator('.reveal-source');
    const viewer = page.locator('#image-dialog[open]');
    try {
      await button.tap();
      await card.locator('a.open-image').tap();
      await viewer.waitFor();
      assert.equal(await viewer.locator('img').getAttribute('src'), 'media/zoo/' + id + '/original.webp');
      await viewer.locator('img').evaluate(image => image.decode());
      assert.equal(await viewer.locator('.switch-pair').textContent(), 'Show result');
      assert.equal(await button.getAttribute('aria-busy'), 'true');
    } finally {
      release();
    }
    await card.locator('button[aria-pressed="true"]:not([aria-busy])').waitFor({state: 'attached'});
    assert.equal(await viewer.locator('img').getAttribute('src'), await card.locator('a.open-image').getAttribute('href'));
    await page.keyboard.press('Escape');
    await viewer.waitFor({state: 'hidden'});
    await button.tap();
    assert.match(await card.locator('a.open-image').getAttribute('href'), /overlay\.webp$/);
  });

  await check('task index, Cell Painting and reduced motion', { viewport: PHONE, reducedMotion: 'reduce' }, async page => {
    await visit(page);
    const list = page.locator('.tour-choices');
    const tabs = list.getByRole('tab');
    assert.equal(await tabs.count(), 6);
    assert.equal(await page.locator('.tour-screen video[src]').count(), 0);
    await tabs.first().press('ArrowDown');
    await page.locator('#measurements:visible').waitFor();
    await tabs.nth(1).press('End');
    await page.locator('#kinetics:visible').waitFor();
    assert.equal(await list.locator('[aria-selected="true"]').getAttribute('aria-controls'), 'kinetics');
    assert.equal(await page.locator('.tour-screen video[src]').count(), 0);
    await page.locator('.tour-guide a').click();
    assert.equal(new URL(page.url()).hash, '#automation');
    assert.equal(await page.locator('.session-screen video[src]').count(), 0);
    await page.locator('#agent-matches > summary').click();
    assert.equal(await page.locator('.session-screen video[src]').count(), 0);
    await page.locator('a[href="examples.html#cell-painting"]').click();
    const frame = page.locator('.agent-frame');
    for (const id of [31, 34, 30, 25]) {
      const match = page.locator('.agent-example [data-cell="' + id + '"]');
      await match.click();
      await page.locator('.agent-example [data-cell="' + id + '"][aria-pressed="true"]').waitFor();
      assert.equal(await frame.getAttribute('href'), 'media/agent/cell-' + id + '.png');
      assert.equal(await frame.locator('img').getAttribute('src'), await frame.getAttribute('href'));
    }
    assert.match(await page.locator('.cell-note').innerText(), /overlap/);
  });

  await check('mobile menu', { viewport: PHONE, reducedMotion: 'reduce' }, async page => {
    await visit(page);
    await exerciseMobileMenu(page);
  });

  await check('full-screen native pixel modal', { viewport: PHONE, reducedMotion: 'reduce' }, async page => {
    await visit(page);
    await exerciseModal(page);
  });

  await check('no JavaScript graceful fallback', { viewport: PHONE, javaScriptEnabled: false, reducedMotion: 'reduce' }, async page => {
    await visit(page, '', { waitForFonts: false });
    await exerciseNoScript(page);
  });

  await check('detachable display inspector, theme and full size photo', {viewport:DESKTOP}, async page => {
    await visit(page, '#workspace');
    const photo = page.locator('.desk-window');
    const toggle = page.locator('.desk-separate');
    const panel = page.locator('.desk-inspector');
    const x = (await panel.boundingBox()).x;
    await toggle.press('Enter');
    await page.waitForFunction(left => document.querySelector('.desk-inspector').getBoundingClientRect().x > left + 8, x);
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
    await page.locator('[data-skin="Paper"]').click();
    await page.locator('[data-skin="Paper"][aria-pressed=true]').waitFor();
    assert.ok(await photo.evaluate(el => Array.from(el.querySelectorAll('img')).every(img => img.src === el.href && img.src.endsWith('paper.png'))));
    await photo.click();
    await page.locator('#image-dialog[open] img[src$="paper.png"]').first().waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#image-dialog[open]').waitFor({state:'detached'});
    await toggle.press('Space');
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
    await page.locator('[data-skin="Black"]').click();
    await page.locator('.desk-window[href$="black.png"]').waitFor();
  });

  await check('channel agent enters colour, drags the knob and yields to touch', {viewport:PHONE,hasTouch:true}, async page => {
    await visitMixer(page);
    const mixer = page.locator('.mix');
    const rows = mixer.locator('.mix-row');
    const slider = rows.first().locator('input[type=range]');
    await page.waitForFunction(() => {
      const input = document.querySelector('[data-act="type"] .mix-code input');
      return input && input.value.length > 0 && input.value.length < 6;
    });
    await page.waitForFunction(() => {
      const range = document.querySelector('[data-act="slide"] input[type=range]');
      return range && range.valueAsNumber > 69 && range.valueAsNumber < 99;
    });
    const sample = await slider.evaluate(input => {
      const box = input.getBoundingClientRect(), pin = document.querySelector('.mix-tip').getBoundingClientRect();
      const r = parseFloat(getComputedStyle(input).getPropertyValue('--knob'))/2;
      return [pin.x + pin.width/2 - box.x - r - (box.width - 2*r) * input.valueAsNumber/100,
        pin.y + pin.height/2 - box.y - box.height/2, document.querySelector('.mix-code input').value];
    });
    near(sample[0],0,'moving knob X');
    near(sample[1],0,'moving knob Y');
    assert.equal(sample[2],'FF623D');
    await slider.tap();
    assert.ok(await mixer.locator('.mix-pet svg').isHidden());
    assert.equal(await mixer.getAttribute('data-directing'),null);
    await mixer.locator('.mix-restore').tap();
    assert.deepEqual(await rows.locator('[type=range]').evaluateAll(nodes=>nodes.map(el=>el.value)),['100','100','100']);
    await mixer.locator('.mix-run').tap();
    await mixer.locator('.mix-pet svg').waitFor();
  });

  await check('channel mix restores original pixels and honours reduced motion', {viewport:DESKTOP,reducedMotion:'reduce'}, async page => {
    const retired = [];
    page.on('request', request => {
      if (/measurement\/(labels\.webp|membrane\.webp|actin-raw|object-)|measurement-lab\.js/.test(request.url())) retired.push(request.url());
    });
    await visitMixer(page);
    const mixer = page.locator('.mix[data-loaded]');
    await mixer.waitFor();
    assert.ok(await mixer.locator('.mix-pet svg').isHidden());
    assert.ok(await mixer.locator('.mix-run').isHidden());
    const snapshot = async selector => page.locator(selector).evaluate(c => {
      const ctx = c.getContext('2d');
      const data = ctx.getImageData(0,0,c.width,c.height).data;
      let h = 0;
      for (const value of data) h = Math.imul(h,31) + value | 0;
      return h;
    });
    const field = '.mix-field canvas';
    const original = await snapshot(field);
    const hex = mixer.locator('input[type=text]').nth(1);
    await hex.fill('#FF0099');
    assert.equal(await mixer.locator('input[type=color]').nth(1).inputValue(), '#ff0099');
    const pink = await snapshot(field);
    assert.notEqual(pink,original);
    await mixer.locator('input[type=range]').nth(1).press('Home');
    const hidden = await snapshot(field);
    assert.notEqual(hidden,pink);
    await mixer.locator('.mix-field').press('Enter');
    await page.locator('.mix-dialog[open]').waitFor();
    assert.equal(await snapshot('.mix-dialog canvas'),hidden);
    await page.keyboard.press('Escape');
    await page.locator('.mix-dialog').waitFor({state:'hidden'});
    const reset = mixer.locator('.mix-restore');
    await reset.press('Space');
    await twoFrames(page);
    assert.ok(await reset.evaluate(button => button === document.activeElement));
    assert.ok(await page.locator('.mix-dialog').isHidden());
    assert.equal(await snapshot(field),original);
    assert.deepEqual(retired,[]);
  });

  await check('channel mixer rejects a missing registered panel', {viewport:PHONE}, async page => {
    await page.route('**/media/motion/colony.svg', route => route.fulfill({
      contentType:'image/svg+xml', body:'<svg xmlns="http://www.w3.org/2000/svg"/>',
    }));
    await visitMixer(page);
    await page.locator('#cross-channel[data-unavailable] .mix-fallback a').waitFor();
    assert.ok(await page.locator('.mix-panel').isHidden());
    await page.locator('.mix-field img').evaluate(img => img.decode());
    assert.ok(await page.locator('.mix-field img').isVisible());
    assert.ok(await page.locator('.mix-field').isDisabled());
  });


  await check('archived 16-bit contrast invariance', { viewport: DESKTOP }, exerciseRawContrastInvariance);
  await check('archived parent vs child 2000px revision diff', { viewport: DESKTOP }, exerciseRevisionDiff);
  await check('model wipe comparison', { viewport: DESKTOP }, exerciseComparison);
  await check('manual MCP permission schematic', { viewport: PHONE }, async page => {
    await visit(page, '#assistant');
    await exerciseManualDiagram(page);
  });
  await check('downloads Store 1.0.177.0 and BibTeX citation', { viewport: DESKTOP }, exerciseDownloadsAndCitation);

  await check('trace plot and calibrated provenance', { viewport: DESKTOP }, async page => {
    await visit(page, '#workflows');
    await page.locator('#trace-workbench[data-trace-state="ready"]').waitFor();
    assert.equal(await page.locator('#trace-overlay .cell-poly').count(), 38);
    assert.equal(await page.locator('#trace-scatter .plot-dot').count(), 38);
    assert.equal((await page.locator('#receipt-cell-id').innerText()).trim(), 'Cell #18');
    assert.equal((await page.locator('#receipt-nearest').innerText()).trim(), '15.27 µm (Cell #12)');
    const record = await page.request.get(new URL('media/measurement/colony-cells.json', base).href);
    const { cells, pitchUm } = await record.json();
    await page.locator('#trace-scatter .plot-dot[data-cell-id="4"]').click();
    assert.equal((await page.locator('#receipt-cell-id').innerText()).trim(), 'Cell #4');
    const c4 = cells.find(c => c.id === 4);
    const n4 = cells.find(c => c.id === c4.nearestId);
    const line = await page.locator('.trace-distance').evaluate(el => ['x1', 'y1', 'x2', 'y2'].map(k => Number(el.getAttribute(k))));
    assert.deepEqual(line, [c4.cx, c4.cy, n4.cx, n4.cy]);
    assert.equal((Math.hypot(line[0] - line[2], line[1] - line[3]) * pitchUm).toFixed(4), c4.nearestUm.toFixed(4));
    await page.locator('#trace-workbench .filter-chip[data-filter="gated"]').click();
    assert.equal((await page.locator('#trace-count').innerText()).trim(), '19 of 38 in gate');
  });

  await check('nearest cells follow the recorded chain, filter and reset', { viewport: PHONE }, async page => {
    await visit(page, '#workflows');
    const root = page.locator('#trace-workbench[data-trace-state="ready"]');
    const next = root.locator('.follow-nearest');
    const path = () => root.locator('[data-neighbor]').allTextContents();
    await root.waitFor();
    assert.deepEqual(await path(), ['18']);
    for (const id of [12, 11, 13]) {
      await next.click();
      assert.equal(await root.locator('#receipt-cell-id').innerText(), 'Cell #' + id);
      assert.equal(await root.locator('.cell-poly.is-selected').getAttribute('data-cell-id'), String(id));
      assert.equal(await root.locator('.plot-dot.is-selected').getAttribute('data-cell-id'), String(id));
    }
    assert.ok(await next.isDisabled());
    assert.deepEqual(await path(), ['18', '12', '11', '13']);
    assert.match(await root.locator('#follow-note').innerText(), /11 and 13/);
    await root.locator('[data-neighbor="12"]').click();
    assert.deepEqual(await path(), ['18', '12']);
    assert.ok(await next.isEnabled());
    await root.locator('.plot-dot[data-cell-id="1"]').press('Enter');
    await root.locator('[data-filter="gated"]').click();
    assert.deepEqual(await path(), ['1']);
    assert.ok(await next.isDisabled());
    assert.match(await root.locator('#follow-note').innerText(), /outside the filter/);
    await root.locator('.step-reset').click();
    assert.deepEqual(await path(), ['18']);
    assert.ok(await next.isEnabled());
  });

  await check('linked magnifiers sample registered channels of the native export', { viewport: DESKTOP }, async page => {
    await visit(page, '#study');
    const figure = page.locator('.study-print');
    const image = figure.locator('img');
    await image.evaluate(async el => {
      el.scrollIntoView({block: 'center', behavior: 'instant'});
      await el.decode();
    });
    await twoFrames(page);
    const bounds = await image.boundingBox();
    const scale = bounds.width / 3168;
    await page.mouse.move(bounds.x + scale * (1072 + 480), bounds.y + scale * (274 + 464));
    await page.locator('.study-print[data-inspect]').waitFor();
    const sample = () => figure.locator('.channel-lens').evaluateAll(items => items.map(el => {
      const radius = parseFloat(el.style.width) / 2;
      const unit = parseFloat(el.style.backgroundSize) / 3168;
      return [(radius - parseFloat(el.style.backgroundPositionX)) / unit,
        (radius - parseFloat(el.style.backgroundPositionY)) / unit, unit];
    }));
    const values = await sample();
    assert.equal(values.length, 3);
    for (const [i, origin] of [24, 1072, 2120].entries()) {
      near((values[i][0] - origin - 480) * scale, 0, 'same column across panels');
      near((values[i][1] - 274 - 464) * scale, 0, 'same row across panels');
      assert.ok(Math.abs(values[i][2] / scale - 2.5) < 0.001);
    }
    await figure.press('ArrowRight');
    for (const [i, value] of (await sample()).entries()) near(value[0] - values[i][0], 32, 'keyboard inspection');
    await figure.press('Escape');
    assert.equal(await figure.getAttribute('data-inspect'), null);
    await figure.click();
    const size = await page.locator('dialog[open] img:visible').first().evaluate(async el => {
      await el.decode();
      return [el.naturalWidth, el.naturalHeight];
    });
    assert.deepEqual(size, [3168, 1718]);
  });

  await check('mismatched trace field fallback', { viewport: PHONE }, async page => {
    await page.route('**/media/measurement/colony-cells.json', async route => {
      const response = await route.fetch();
      const field = await response.json();
      await route.fulfill({ response, json: { ...field, zIndex: field.zIndex + 1 } });
    });
    await visit(page, '#workflows');
    await page.locator('#trace-workbench[data-trace-state="fallback"]').waitFor();
    assert.ok(await page.locator('.trace-fallback').isVisible());
    assert.ok(await page.locator('.trace-follow').isHidden());
    assert.equal(await page.locator('#trace-workbench [data-cell-id]').count(), 0);
  });

  await check('looping video and full-window inspection on examples and workbench', { viewport: DESKTOP }, async (page, evidence) => {
    await exerciseFilms(page, 'examples.html#film', evidence);
    await exerciseFilms(page, 'workbench.html#films', evidence);
  });

  await check('specimen section and channels', { viewport: DESKTOP }, exerciseSpecimen);
  await check('specimen manifest failure', { viewport: DESKTOP }, async page => {
    await page.route(specimenRoute, route => route.abort());
    await visit(page, 'examples.html#specimen');
    await assertFallback(page);
  }, { expectedResourceFailures: true });
  await check('specimen projection fallback', { viewport: DESKTOP }, async page => {
    const manifest = await manifestFrom(page);
    const manifestUrl = new URL('media/specimen.json', base);
    for (const path of [manifest.fallback, manifest.sections[manifest.initialSectionIndex].src]) {
      await page.route(new URL(path, manifestUrl).href, route => route.abort());
    }
    await visit(page, 'examples.html#specimen');
    await assertFallback(page, true);
  }, { expectedResourceFailures: true });
  await check('specimen texture failure and recovery', { viewport: DESKTOP }, async page => {
    const manifest = await manifestFrom(page);
    const next = manifest.sections[manifest.initialSectionIndex + 1];
    await page.route(new URL(next.src, new URL('media/specimen.json', base)).href, route => route.abort());
    const slider = await specimenReady(page, manifest);
    const original = await pixels(page);
    const from = (await page.locator(displayZ).innerText()).trim();
    await slider.press('ArrowRight');
    await page.waitForFunction(({ f, t }) => {
      const status = document.querySelector('#specimen-pending').textContent;
      return status.includes(f) && status.includes(t);
    }, { f: from, t: `Z${next.zIndex}` });
    assert.equal((await page.locator(displayZ).innerText()).trim(), from);
    assert.equal(await pixels(page), original);
    await slider.press('ArrowLeft');
    await page.waitForFunction(() => !document.querySelector('#specimen-pending').textContent.trim());
    assert.equal(await pixels(page), original);
  }, { expectedResourceFailures: true });

  await check('subpages release-aware Model Zoo, Workbench, Guide, Compare, Releases', { viewport: NARROW }, async page => {
    for (const slug of ['workbench', 'models', 'guide', 'compare', 'updates', 'privacy']) {
      await visit(page, `${slug}.html`);
      assert.equal(await page.locator('main h1').count(), 1, `${slug} h1`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${slug} 320px overflow`);
    }

    // Current development collection and both public catalogs
    await visit(page, 'models.html');
    const choices = () => page.locator('.model-family:visible').evaluateAll(tiles => tiles.flatMap(tile => {
      const picker = tile.querySelector('select');
      return picker ? [...picker.options].map(option => option.value) : [tile.querySelector('.model-entry').id];
    }));
    const licenses = page.locator('.model-entry details dt').filter({ hasText: 'Model weights license' });
    assert.equal(await licenses.count(), 91);
    assert.equal(await page.locator('.model-entry:visible').count(), 45);
    assert.deepEqual((await choices()).sort(), await page.locator('.model-entry').evaluateAll(entries => entries.map(el => el.id).sort()));
    assert.equal(await page.locator('[data-setup="local"]').count(), 88);
    assert.equal(await page.locator('[data-setup="study"]').count(), 1);
    assert.equal(await page.locator('[data-setup="external"]').count(), 2);
    assert.equal(await page.locator('.model-entry [data-input]').count(), 88);
    assert.equal(await page.locator('.model-entry:has(.unpaired) .reveal-source').count(), 0);
    const pair = page.locator('#cellpose-sam-v2');
    const reveal = pair.locator('.reveal-source');
    await reveal.click();
    await pair.locator('.open-image.show-input').waitFor();
    assert.match(await pair.locator('.open-image').getAttribute('href'), /original\.webp$/);
    await pair.locator('a.open-image').click();
    const viewer = page.locator('#image-dialog[open]');
    await viewer.locator('button.switch-pair').click();
    await viewer.locator('img[src$="/overlay.webp"]').waitFor();
    await viewer.locator('button.switch-pair').click();
    await viewer.locator('img[src$="/original.webp"]').waitFor();
    await page.keyboard.press('Escape');
    await viewer.waitFor({ state: 'hidden' });
    await reveal.click();
    assert.match(await pair.locator('.open-image').getAttribute('href'), /overlay\.webp$/);
    await page.getByLabel('Find a model').fill('spotiflow smfish');
    // Both checkpoints have a real yeast smFISH image.
    assert.deepEqual((await choices()).sort(),
      ['spotiflow-smfish-3d', 'spotiflow-synth-3d']);
    await page.getByLabel('Find a model').fill('');
    // Models release selector pairs Store 1.0.177.0 with latest development (91 choices) while preserving standalone (17) and Mac beta 3 (15)
    assert.match(await page.locator('#model-release option[value="development"]').textContent(), /1\.0\.177\.0/);
    assert.match(await page.locator('#model-release option[value="current"]').textContent(), /Standalone beta 5.*17/);
    await page.getByRole('combobox', { name: 'Release' }).click();
    await page.locator('#model-release-menu [role="option"][data-value="current"]').click();
    assert.deepEqual((await choices()).sort(), await page.locator('.model-entry:not([data-route="absent"])').evaluateAll(entries =>
      entries.filter(el => [...el.querySelectorAll('dt')].some(dt => dt.textContent === 'Model weights license')).map(el => el.id).sort()));
    assert.equal(await page.locator('.reader-head img').count(), 0, 'catalog images appear only in their entries');
    assert.equal((await choices()).length, 17, 'Store/Win116/Mac99 shows all 17 profiles');
    await page.getByRole('combobox', { name: 'Workflow' }).click();
    await page.locator('#model-route-menu [role="option"][data-value="external"]').click();
    assert.equal((await choices()).length, 2, 'current release has 2 external profiles');
    await page.getByRole('combobox', { name: 'Release' }).click();
    await page.locator('#model-release-menu [role="option"][data-value="beta3"]').click();
    assert.equal((await choices()).length, 4, 'Mac beta 3 has 4 external profiles');
    await page.getByLabel('Find a model').fill('organoid');
    assert.equal(await page.locator('.model-entry:visible').count(), 1);
    await page.locator('.model-entry:visible summary').click();
    const inspector = page.locator('#model-inspector[open]');
    await inspector.waitFor({ state: 'visible' });
    assert.match(await inspector.innerText(), /Track over time/);
    await page.keyboard.press('Escape');
    await inspector.waitFor({ state: 'hidden' });
    await page.getByLabel('Find a model').fill('zzzz');
    await page.getByRole('button', { name: 'Clear filters' }).click();
    assert.equal((await choices()).length, 15, 'Mac beta 3 has 15 total profiles');

    // Workbench page: real captures, volume switcher, 8 themes, no fake simulator
    await visit(page, 'workbench.html');
    assert.equal(await page.locator('#modular-studio').count(), 0, 'fake layout simulator removed');
    assert.equal(await page.locator('.wb-theme-item').count(), 8, '8 desktop themes listed');
    await page.locator('[data-wb-vol-src="media/workbench/mri.png"]').click();
    assert.match(await page.locator('#wb-vol-img').getAttribute('src'), /workbench\/mri\.png/);

    await page.locator('.wb-theme-item:has([value="paper"])').click();
    await page.locator('#theme-capture[href$="paper.png"]').waitFor();
    assert.ok(await page.locator('#theme-capture img').evaluate(async img => {
      await img.decode();
      return img.naturalWidth === 1366 && img.naturalHeight === 900;
    }));

    // Guide page: Store install + Windows notes + Open in Chat + search
    await visit(page, 'guide.html');
    assert.ok((await page.locator('#install a[href="https://apps.microsoft.com/detail/9N9HLLK187WN"]').count()) >= 1);
    assert.ok(await page.locator('#windows-notes').isVisible());
    const chatTrigger = page.locator('.docs-inline-actions [data-docs-chat-trigger]');
    await chatTrigger.click();
    assert.match(await page.locator('.docs-inline-actions [data-open-in="chatgpt"]').getAttribute('href'), /^https:\/\/chatgpt\.com\/\?hints=search/);
    await chatTrigger.press('Escape');
    const search = page.getByLabel('Search the guide');
    await search.fill('How do I add a scale bar?');
    await page.locator('#guide-results a[href="#calibration"]').click();
    assert.equal(new URL(page.url()).hash, '#calibration');
    await search.fill('zzzz');
    assert.match(await page.locator('#guide-results [role="status"]').innerText(), /No matching topics/);
    await page.getByRole('button', { name: 'Clear', exact: true }).click();
    assert.ok(await page.locator('#first-study').isVisible());

    // Compare page
    await visit(page, 'compare.html');
    assert.equal(await page.locator('.cmp-matrix thead th').count(), 7);
    assert.equal(await page.locator('.cmp-versus:visible').count(), 5);
    await page.locator('[data-cmp-filter="imaris"]').click();
    assert.equal(await page.locator('.cmp-versus:visible').count(), 1);
    await page.locator('[data-cmp-filter="all"]').click();
    assert.equal(await page.locator('.cmp-versus:visible').count(), 5);

    // Releases page: 1.0.177.0 + retained 1.0.124.0 + Bio-Formats boundary for ND2
    await visit(page, 'updates.html');
    assert.equal(await page.locator('.release-map tbody tr').count(), 4);
    const table = page.locator('.release-map-wrap');
    assert.ok(await table.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'release links fit on mobile');
    const releases = page.locator('.release-map tbody tr');
    assert.match(await releases.first().innerText(), /macOS.*Apple silicon/);
    assert.match(await releases.nth(1).innerText(), /Windows.*Microsoft Store/);
    const updatesText = await page.locator('main').innerText();
    assert.ok(updatesText.includes('1.0.177.0'));
    assert.ok(updatesText.includes('0.2.0-beta.6 (177)'));
    assert.ok(updatesText.includes('31 December 2026'));
    assert.ok(updatesText.includes('29 December 2026'));
    assert.ok(!updatesText.includes('Pending release'), 'Store 1.0.177.0 release date is populated');
    assert.ok(updatesText.includes('1.0.124.0'));
    assert.doesNotMatch(updatesText, /native[^.\n]*ND2/i, 'never claim native ND2 support');
  });

  await check('Model Zoo rows align horizontally and Inspector opens without pushing grid', { viewport: DESKTOP }, async (page, evidence) => {
    for (const vp of [DESKTOP, TABLET]) {
      await page.setViewportSize(vp);
      await visit(page, 'models.html');
      await twoFrames(page);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= PIXEL, `models.html overflow at ${vp.width}: ${overflow}px`);

      const metrics = await page.locator('.model-family:visible').evaluateAll(tiles => tiles.map(tile => {
        const entry = tile.querySelector('.model-entry:not([hidden])');
        const fig = entry.querySelector('a.open-image').getBoundingClientRect();
        const heading = entry.querySelector('h2').getBoundingClientRect();
        const route = entry.querySelector('.model-route').getBoundingClientRect();
        const details = entry.querySelector('details').getBoundingClientRect();
        const summary = entry.querySelector('summary').getBoundingClientRect();
        const card = tile.getBoundingClientRect();
        return {
          id: entry.id,
          left: Math.round(card.left),
          top: card.top,
          bottom: card.bottom,
          figBottom: fig.bottom,
          h2Top: heading.top,
          routeTop: route.top,
          detailsTop: details.top,
          summaryBottom: summary.bottom,
        };
      }));
      const cols = vp.width >= 1024 ? 3 : 2;
      assert.ok(metrics.length >= cols * 3);
      for (let i = 0; i < metrics.length; i += cols) {
        const row = metrics.slice(i, i + cols);
        const ref = row[0];
        for (const item of row.slice(1)) {
          near(item.top, ref.top, `${vp.width} row ${i} card top (${item.id})`);
          near(item.bottom, ref.bottom, `${vp.width} row ${i} card bottom (${item.id})`);
          near(item.figBottom, ref.figBottom, `${vp.width} row ${i} image bottom (${item.id})`);
          near(item.h2Top, ref.h2Top, `${vp.width} row ${i} title top (${item.id})`);
          near(item.routeTop, ref.routeTop, `${vp.width} row ${i} route top (${item.id})`);
          near(item.detailsTop, ref.detailsTop, `${vp.width} row ${i} divider top (${item.id})`);
          near(item.summaryBottom, ref.summaryBottom, `${vp.width} row ${i} footer bottom (${item.id})`);
        }
      }
      evidence.push({ viewport: vp.width, alignedCards: metrics.length, cols });
    }

    // Verify every <select> on models.html uses the custom animated dropdown
    await page.setViewportSize(DESKTOP);
    await visit(page, 'models.html');
    const unenhanced = await page.locator('select:not([data-dd-enhanced="true"])').count();
    assert.equal(unenhanced, 0, 'every select on models.html is custom enhanced');

    // Open rightmost card custom variant menu (Spotiflow, 6 variants) and verify zero tile shift & zero overflow
    const spotiflowTile = page.locator('.model-family:has(#spotiflow-fluo-live)');
    const row1Card1 = page.locator('.model-family:visible').nth(0);
    const row2Card = page.locator('.model-family:visible').nth(3);
    const beforeRow1 = await row1Card1.boundingBox();
    const beforeRow2 = await row2Card.boundingBox();
    const spotTrigger = spotiflowTile.locator('.model-picker .loci-dd-trigger');
    await spotTrigger.click();
    const spotMenu = spotiflowTile.locator('.model-picker .loci-dd-menu');
    await spotMenu.waitFor({ state: 'visible' });
    await page.waitForTimeout(220);
    const openOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(openOverflow <= PIXEL, `rightmost variant menu causes no horizontal overflow (${openOverflow}px)`);
    const duringRow1 = await row1Card1.boundingBox();
    const duringRow2 = await row2Card.boundingBox();
    near(duringRow1.y, beforeRow1.y, 'row 1 stays fixed when variant menu opens');
    near(duringRow2.y, beforeRow2.y, 'row 2 stays fixed when variant menu opens');
    await spotMenu.locator('[role="option"][data-value="spotiflow-general"]').hover();
    assert.ok(await spotMenu.locator('.loci-dd-highlight.is-visible').count() === 1, 'gliding highlight activates on hover');
    await spotMenu.locator('[role="option"][data-value="spotiflow-general"]').click();
    assert.equal(await spotiflowTile.locator('.model-entry:visible').getAttribute('id'), 'spotiflow-general');
    await twoFrames(page);
    const afterSelectRow2 = await row2Card.boundingBox();
    near(afterSelectRow2.y, beforeRow2.y, 'row 2 stays fixed after selecting another variant');
    assert.equal(await page.evaluate(() => window.scrollY), 0, 'selecting a card variant does not jump scroll position');

    // Open Model details on a card in row 1 and verify row 2 stays locked in place
    const trigger = page.locator('#cellpose-sam-v2 summary');
    await trigger.click();
    const inspector = page.locator('#model-inspector[open]');
    await inspector.waitFor({ state: 'visible' });
    await twoFrames(page);
    const afterRow2 = await row2Card.boundingBox();
    near(afterRow2.y, beforeRow2.y, 'row 2 stays fixed when Model Inspector opens');
    assert.equal(await page.locator('#cellpose-sam-v2 details').evaluate(el => el.open), false, 'inline details stay closed under JS');
    assert.equal(await page.locator('#inspector-title').innerText(), 'Cellpose-SAM v2');
    assert.match(await page.locator('#inspector-specs').innerText(), /Segment & measure/);

    // Switch input/result preview inside inspector
    await inspector.locator('[data-inspector-layer="input"]').click();
    assert.ok(await inspector.locator('#inspector-media.showing-input').isVisible());
    await inspector.locator('[data-inspector-layer="result"]').click();
    assert.equal(await inspector.locator('#inspector-media.showing-input').count(), 0);

    // Custom variant dropdown inside inspector: Escape closes dropdown first, then selection syncs card + hash
    const inspDdTrigger = inspector.locator('.inspector-variant-dd .loci-dd-trigger');
    await inspDdTrigger.click();
    await inspector.locator('#inspector-variant-select-menu').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    assert.equal(await inspector.locator('.inspector-variant-dd').getAttribute('data-open'), 'false', 'Escape closes custom variant menu');
    assert.ok(await inspector.isVisible(), 'Escape inside open dropdown keeps Model Inspector open');
    await inspDdTrigger.click();
    await inspector.locator('#inspector-variant-select-menu [role="option"][data-value="cellpose-sam"]').click();
    assert.equal(await page.locator('#inspector-title').innerText(), 'Cellpose-SAM original');
    assert.equal(new URL(page.url()).hash, '#cellpose-sam');

    // Step to next model and back, then Esc restores focus
    await inspector.locator('#inspector-next').click();
    assert.notEqual(await page.locator('#inspector-title').innerText(), 'Cellpose-SAM original');
    await inspector.locator('#inspector-prev').click();
    assert.equal(await page.locator('#inspector-title').innerText(), 'Cellpose-SAM original');
    await page.keyboard.press('Escape');
    await inspector.waitFor({ state: 'hidden' });
    assert.ok(await page.locator('#cellpose-sam summary').evaluate(el => el === document.activeElement), 'Escape restores focus to card trigger');
  });

  await check('Compare tab is in primary navigation and architecture + matrix controls work', { viewport: DESKTOP }, async (page, evidence) => {
    for (const slug of ['index', 'workbench', 'models', 'compare', 'examples', 'guide', 'updates', 'privacy']) {
      await visit(page, slug === 'index' ? '' : `${slug}.html`);
      const navLink = page.locator('.site-nav a[href="compare.html"]');
      assert.equal(await navLink.count(), 1, `${slug} has Compare in primary nav`);
      assert.equal(await page.locator('.mobile-menu a[href="compare.html"]').count(), 1, `${slug} has Compare in mobile menu`);
      if (slug === 'compare') {
        assert.equal(await navLink.getAttribute('aria-current'), 'page');
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= PIXEL, `${slug} desktop nav fits without overflow`);
    }

    await visit(page, '');
    assert.ok(await page.locator('#compare a[href="compare.html#vs-napari"]').isVisible());
    assert.ok(await page.locator('#compare a.flow-link[href="compare.html"]').isVisible());

    await visit(page, 'compare.html');
    // Confirm interactive buttons inherit IBM Plex Sans rather than falling back to Helvetica
    const btnFont = await page.locator('.cmp-action-btn').first().evaluate(el => getComputedStyle(el).fontFamily);
    assert.match(btnFont, /IBM Plex Sans/i, 'compare buttons use site font');
    assert.equal(await page.locator('#architecture .cmp-arch-row').count(), 5);
    assert.equal(await page.locator('#architecture .cmp-arch-strip li').count(), 4);

    const totalRows = await page.locator('.cmp-matrix tbody tr').count();
    assert.equal(totalRows, 10);
    await page.locator('[data-matrix-cat="backend"]').click();
    const backendRows = await page.locator('.cmp-matrix tbody tr:visible').count();
    assert.equal(backendRows, 3);
    await page.locator('[data-matrix-cat="ai"]').click();
    assert.equal(await page.locator('.cmp-matrix tbody tr:visible').count(), 2);
    await page.locator('[data-matrix-cat="all"]').click();
    assert.equal(await page.locator('.cmp-matrix tbody tr:visible').count(), totalRows);
    evidence.push({ totalRows, backendRows });
  });

  await check('Homepage sentinel glyph replaces cartoon pet and follows scroll with useful hover notes', { viewport: DESKTOP }, async (page, evidence) => {
    await visit(page, '');
    // Cartoon #lumen-* definitions are gone; hybrid #loci-sentinel-* symbols drive replay, mixer & companion
    assert.equal(await page.locator('#lumen-body, #lumen-gill, #lumen-eyes').count(), 0, 'cartoon pet defs removed');
    assert.equal(await page.locator('#loci-sentinel-contour').count(), 1, 'hybrid sentinel contour symbol present');
    assert.ok(await page.locator('.guide-pin .sentinel-glyph').count() === 1, 'replay pointer uses hybrid sentinel');
    assert.ok(await page.locator('.mix-pet .sentinel-glyph').count() === 1, 'mixer pointer uses hybrid sentinel');

    const comp = page.locator('#loci-companion');
    const trigger = comp.locator('#companion-trigger');
    // Stays hidden on the initial opening cover so "Scroll to explore" stands alone
    assert.equal(await comp.getAttribute('data-visible'), 'false', 'companion stays hidden on initial hero cover');

    // Scroll to #workspace: companion appears in light tone with useful workspace context
    await page.locator('#workspace').scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.getElementById('loci-companion')?.dataset.visible === 'true');
    assert.equal(await comp.getAttribute('data-tone'), 'light');
    await trigger.hover();
    await page.waitForFunction(() => document.getElementById('loci-companion')?.dataset.expanded === 'true');
    assert.match(await comp.locator('#companion-tag').innerText(), /WORKSPACE/i);
    assert.match(await comp.locator('#companion-body').innerText(), /Black and Paper/i);
    assert.equal(await comp.locator('#companion-links a[href="workbench.html"]').count(), 1);
    const overflowDesktop = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflowDesktop <= PIXEL, `companion causes zero overflow at desktop (${overflowDesktop}px)`);

    // Escape closes the expanded field note and restores focus to trigger
    await page.keyboard.press('Escape');
    assert.equal(await comp.getAttribute('data-expanded'), 'false');
    assert.ok(await trigger.evaluate(el => el === document.activeElement));

    // Scroll to #workflows: live cell telemetry updates and adapts on cell stepping
    await page.locator('#workflows').scrollIntoViewIfNeeded();
    await page.waitForFunction(() => /PROVENANCE/i.test(document.getElementById('companion-tag')?.textContent || ''));
    const beforeWhisper = await comp.locator('#companion-whisper').innerText();
    assert.match(beforeWhisper, /0\.108/);

    // Scroll to #download: automatically switches to dark tone
    await page.locator('#download').scrollIntoViewIfNeeded();
    await page.waitForFunction(() => /DOWNLOAD/i.test(document.getElementById('companion-tag')?.textContent || ''));
    assert.equal(await comp.getAttribute('data-tone'), 'dark');

    // Opening a modal dialog hides the companion automatically
    await page.locator('#study').scrollIntoViewIfNeeded();
    await page.locator('#study .study-print').click();
    await page.locator('#image-dialog[open]').waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.getElementById('loci-companion')?.dataset.visible === 'false');
    await page.keyboard.press('Escape');
    await page.locator('#image-dialog[open]').waitFor({ state: 'detached' });

    // Homepage-only scope: companion does NOT load on subpages
    await visit(page, 'models.html');
    assert.equal(await page.locator('#loci-companion').count(), 0, 'companion stays homepage-only');
    await visit(page, 'compare.html');
    assert.equal(await page.locator('#loci-companion').count(), 0, 'companion stays homepage-only on compare');

    // Mobile tap-to-open & zero horizontal overflow
    await page.setViewportSize(PHONE);
    await visit(page, '#workflows');
    await page.waitForFunction(() => document.getElementById('loci-companion')?.dataset.visible === 'true');
    await trigger.click();
    assert.equal(await comp.getAttribute('data-expanded'), 'true');
    const overflowPhone = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflowPhone <= PIXEL, `companion causes zero overflow on phone (${overflowPhone}px)`);
    await page.keyboard.press('Escape');
    assert.equal(await comp.getAttribute('data-expanded'), 'false');
    evidence.push({ beforeWhisper, overflowDesktop, overflowPhone });
  });
} finally {
  await browser.close();
  if (values.out) {
    await writeFile(resolve(values.out, `${values.browser}-report.json`), JSON.stringify(report, null, 2) + '\n');
  }
}

const passed = report.checks.filter(item => item.passed).length;
assert.ok(report.checks.length, 'no selected checks matched');
console.log(`${passed}/${report.checks.length} showcase checks passed in ${values.browser} ${report.version}`);
if (passed !== report.checks.length) process.exitCode = 1;
