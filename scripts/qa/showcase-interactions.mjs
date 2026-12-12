// node scripts/qa/showcase-interactions.mjs --base http://127.0.0.1:8000/ [--out /path/to/evidence]
// Requires desktop's Playwright or LOCI_PLAYWRIGHT pointing to a Playwright module.
// Chrome is the default. --browser webkit uses a preinstalled Playwright WebKit.
// --only 'tabs|history' selects named checks for a focused rerun.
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
const PIXEL = 1; // CSS pixels, including fractional layout and scroll rounding.
const MODES = '#mode-tabs .mode-tab';
const PANEL = '.mode-panel:not([hidden])';
const IMAGE = `${PANEL} .workbench-frame img`;
const ANCHORS = ['top', 'modes', 'workflows', 'specimen', 'assistant', 'engineering', 'film', 'download'];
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
      await page.screenshot({ path: file, timeout: WAIT }).catch(error => entry.errors.push(error.message));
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

function twoFrames(page) {
  return page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function geometry(page) {
  return page.evaluate(panel => {
    const selectors = {
      heading: '#hero-heading',
      brand: '.brand',
      tabs: '#mode-tabs',
      stage: `${panel} .workbench-frame`,
      downstream: '#modes + section',
    };
    const boxes = {};
    for (const [name, selector] of Object.entries(selectors)) {
      const node = document.querySelector(selector);
      if (!node) throw new Error(`Missing layout target ${selector}`);
      const { left, top, width, height } = node.getBoundingClientRect();
      if (!width || !height) throw new Error(`Empty layout target ${selector}`);
      boxes[name] = { x: left + scrollX, y: top + scrollY, width, height };
    }
    return {
      boxes,
      stacked: matchMedia('(max-width: 1040px)').matches,
      captionGap: document.querySelector('#modes + section').getBoundingClientRect().top -
        document.querySelector(panel + ' .fig-meta').getBoundingClientRect().bottom,
      scroll: { x: scrollX, y: scrollY },
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      notesOpen: [...document.querySelectorAll(`${panel} details`)].some(details => details.open),
    };
  }, PANEL);
}

function near(actual, expected, description) {
  assert.ok(Math.abs(actual - expected) <= PIXEL, `${description}: ${expected} → ${actual} CSS px`);
}

function stableLayout(before, after, label, switching = false) {
  assert.ok(after.overflow <= PIXEL, `${label}: ${after.overflow}px document overflow`);
  assert.equal(after.notesOpen, false, `${label}: expected collapsed details`);
  for (const [name, box] of Object.entries(before.boxes)) {
    for (const field of Object.keys(box)) {
      if (name === 'downstream' && field === 'height') continue;
      // Stacked captions reflow to their content when switching views. Decoding
      // the image within a selected view must still preserve every position.
      if (name === 'downstream' && field === 'y' && switching && after.stacked) {
        assert.ok(after.captionGap >= 0 && after.captionGap <= 33, label + ': compact spacing after caption');
        continue;
      }
      near(after.boxes[name][field], box[field], `${label}: ${name}.${field}`);
    }
  }
}

async function measureImage(page) {
  const image = page.locator(IMAGE);
  await image.waitFor({ state: 'visible' });
  await page.waitForFunction(selector => {
    const img = document.querySelector(selector);
    return img?.complete && img.naturalWidth > 0;
  }, IMAGE, { timeout: WAIT });
  await image.evaluate(img => img.decode());
  return image.evaluate(img => {
    const box = img.getBoundingClientRect();
    const style = getComputedStyle(img);
    const number = name => Number.parseFloat(style[name]);
    const width = img.clientWidth - number('paddingLeft') - number('paddingRight');
    const height = img.clientHeight - number('paddingTop') - number('paddingBottom');
    const widthScale = width / img.naturalWidth;
    const heightScale = height / img.naturalHeight;
    const fit = style.objectFit;
    const scale = fit === 'scale-down' ? Math.min(1, widthScale, heightScale) :
      fit === 'contain' ? Math.min(widthScale, heightScale) : fit === 'none' ? 1 :
        fit === 'cover' ? Math.max(widthScale, heightScale) : null;
    const rendered = scale === null ? [width, height] : [img.naturalWidth * scale, img.naturalHeight * scale];
    const offsets = style.objectPosition.split(' ').map((offset, axis) => {
      if (offset.endsWith('%')) return ((axis === 0 ? width : height) - rendered[axis]) * Number.parseFloat(offset) / 100;
      if (offset.endsWith('px')) return Number.parseFloat(offset);
      throw new Error(`Unsupported image object-position: ${style.objectPosition}`);
    });
    const x = box.left + number('borderLeftWidth') + number('paddingLeft') + offsets[0];
    const y = box.top + number('borderTopWidth') + number('paddingTop') + offsets[1];
    const content = { left: x, top: y, right: x + rendered[0], bottom: y + rendered[1] };
    const croppedCorners = (current, bounds) => {
      const radii = [
        current.borderTopLeftRadius, current.borderTopRightRadius,
        current.borderBottomLeftRadius, current.borderBottomRightRadius,
      ];
      const left = content.left - bounds.left;
      const right = bounds.right - content.right;
      const top = content.top - bounds.top;
      const bottom = bounds.bottom - content.bottom;
      const insets = [[left, top], [right, top], [left, bottom], [right, bottom]];
      return radii.flatMap((radius, index) => {
        const [horizontal, vertical = horizontal] = radius.split(' ');
        const pixels = (value, size) => Number.parseFloat(value) * (value.endsWith('%') ? size / 100 : 1);
        const rx = pixels(horizontal, bounds.width);
        const ry = pixels(vertical, bounds.height);
        if (!rx || !ry) return [];
        const [dx, dy] = insets[index];
        // Corners within both axes of a radius must be inside its ellipse.
        const distance = Math.hypot(Math.max(0, rx - dx) / rx, Math.max(0, ry - dy) / ry);
        return distance > 1 ? [index] : [];
      });
    };
    const clips = [];
    const stage = img.closest('.workbench-frame');
    const panel = img.closest('.mode-panel');
    for (let node = img; node; node = node.parentElement) {
      const current = getComputedStyle(node);
      const bounds = node.getBoundingClientRect();
      const clipX = node === img || node === stage || current.overflowX !== 'visible';
      const clipY = node === img || node === stage || current.overflowY !== 'visible';
      const clipsRadii = node === img || (current.overflowX !== 'visible' && current.overflowY !== 'visible');
      if (clipX || clipY) {
        clips.push({
          node: node.tagName + (node.className ? `.${node.className}` : ''),
          x: clipX && Math.min(content.left - bounds.left, bounds.right - content.right),
          y: clipY && Math.min(content.top - bounds.top, bounds.bottom - content.bottom),
          corners: clipsRadii ? croppedCorners(current, bounds) : [],
        });
      }
      if (node === panel) break;
    }
    return { src: img.currentSrc, alt: img.alt, natural: [img.naturalWidth, img.naturalHeight], width, height, fit, rendered, clips };
  });
}

function uncropped(image) {
  assert.ok(image.alt.trim(), 'workbench image has alternative text');
  assert.ok(image.rendered[0] > 0 && image.rendered[1] > 0, 'image occupies a positive area');
  near(image.rendered[1], image.rendered[0] * image.natural[1] / image.natural[0], 'intrinsic aspect ratio');
  for (const clip of image.clips) {
    assert.ok(clip.x >= -PIXEL && clip.y >= -PIXEL, `image clipped by ${clip.node}: ${JSON.stringify(clip)}`);
    assert.ok(clip.corners.length === 0, `${clip.node} border radius clips ${clip.corners.length} screenshot corners`);
  }
}

async function tabVisibility(tab) {
  return tab.evaluate(node => {
    const button = node.getBoundingClientRect();
    const strip = node.closest('#mode-tabs').getBoundingClientRect();
    const header = document.querySelector('#site-header').getBoundingClientRect();
    return {
      focused: node === document.activeElement,
      left: button.left - Math.max(0, strip.left),
      right: Math.min(innerWidth, strip.right) - button.right,
      top: button.top - Math.max(0, header.bottom),
      bottom: innerHeight - button.bottom,
    };
  });
}

async function activeTab(page, tab) {
  const mode = await tab.getAttribute('data-mode');
  assert.ok(mode);
  assert.equal(await tab.getAttribute('aria-selected'), 'true', mode);
  assert.equal(await tab.getAttribute('tabindex'), '0', mode);
  const panelId = await tab.getAttribute('aria-controls');
  assert.ok(panelId);
  const panel = page.locator(PANEL);
  assert.equal(await panel.count(), 1, mode);
  assert.equal(await panel.getAttribute('id'), panelId, mode);
  assert.equal(await panel.getAttribute('role'), 'tabpanel', mode);
  assert.equal(await panel.getAttribute('aria-labelledby'), await tab.getAttribute('id'), mode);
  assert.equal(await page.locator(`${MODES}[aria-selected="true"]`).count(), 1, mode);
  assert.equal(await page.locator(`${MODES}[tabindex="0"]`).count(), 1, mode);
  assert.equal(new URL(page.url()).hash, await tab.getAttribute('href'), mode);
  return mode;
}

async function exerciseTabs(page, evidence) {
  const readingLayout = await page.locator('h1, .section-intro h2, .hero-intro > p:first-child').evaluateAll(elements => elements.map(el => {
    const style = getComputedStyle(el);
    return {
      tag: el.tagName,
      text: el.textContent.trim(),
      fontSize: parseFloat(style.fontSize),
      lines: Math.round(el.getBoundingClientRect().height / parseFloat(style.lineHeight)),
    };
  }));
  const lineLimits = { H1: page.viewportSize().width < 740 ? 3 : 2, H2: 2, P: 4 };
  for (const block of readingLayout) {
    assert.ok(block.fontSize >= 16 && block.lines > 0 && block.lines <= lineLimits[block.tag],
      `Unexpected text layout (${block.fontSize}px, ${block.lines} lines): ${block.text}`);
  }
  const tabs = page.getByRole('tablist').getByRole('tab');
  assert.equal(await tabs.count(), 6);
  await tabs.first().scrollIntoViewIfNeeded();
  await twoFrames(page);
  const baseline = await geometry(page);
  const captured = new Set();
  const failures = [];
  const record = async (tab, input, before) => {
    await twoFrames(page);
    const immediately = await geometry(page);
    const image = await measureImage(page);
    await twoFrames(page);
    const decoded = await geometry(page);
    const mode = await tab.getAttribute('data-mode');
    evidence.push({ mode, input, before, immediately, decoded, image });
    try {
      await activeTab(page, tab);
      const { focused, left, right } = await tabVisibility(tab);
      assert.ok(left >= -PIXEL && right >= -PIXEL, `${input} must reveal ${mode} in the strip`);
      if (input !== 'click') assert.ok(focused, `${input} must focus ${mode}`);
      for (const sample of [immediately, decoded]) {
        stableLayout({ boxes: { ...baseline.boxes, brand: before.boxes.brand } }, sample, `${input} ${mode}`, true);
        for (const axis of ['x', 'y']) near(sample.scroll[axis], before.scroll[axis], `${input} ${mode} page scroll.${axis}`);
      }
      stableLayout(immediately, decoded, mode + ' decode');
      uncropped(image);
    } catch (error) {
      failures.push(error.message);
    }
    captured.add(image.src);
  };
  for (let index = 0; index < 6; index++) {
    const tab = tabs.nth(index);
    // Scroll the target into view before taking the pre-input snapshot.
    await tab.scrollIntoViewIfNeeded();
    await twoFrames(page);
    const before = await geometry(page);
    await tab.click();
    await record(tab, 'click', before);
  }
  await tabs.last().focus();
  const keyboard = [
    ['Home', 0], ['ArrowRight', 1], ['ArrowRight', 2], ['ArrowRight', 3],
    ['ArrowRight', 4], ['ArrowRight', 5], ['ArrowRight', 0], ['ArrowLeft', 5], ['Home', 0], ['End', 5],
  ];
  for (const [key, index] of keyboard) {
    const before = await geometry(page);
    await page.keyboard.press(key);
    await record(tabs.nth(index), key, before);
  }
  assert.ok(failures.length === 0, [...new Set(failures)].join('\n'));
  assert.equal(captured.size, 6, 'each modality displays a distinct source screenshot');
}

async function decodeStability(page, evidence) {
  // Hold only the initially visible screenshot so the first sample proves it is undecoded.
  const sourcePath = await page.locator(IMAGE).getAttribute('src');
  const source = new URL(sourcePath, base).href;
  let releaseImage;
  const gate = new Promise(resolve => { releaseImage = resolve; });
  await page.route(source, async route => {
    await gate;
    await route.continue();
  });
  try {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.fonts.status === 'loaded');
    const pending = await page.locator(IMAGE).evaluate(img => !img.complete && img.naturalWidth === 0);
    assert.ok(pending, 'initial screenshot is still in flight');
    const before = await geometry(page);
    releaseImage();
    const image = await measureImage(page);
    await twoFrames(page);
    const after = await geometry(page);
    evidence.push({ before, after, image });
    stableLayout(before, after, 'initial screenshot decode');
    near(after.scroll.y, before.scroll.y, 'initial decode page scroll');
    uncropped(image);
  } finally {
    releaseImage();
  }
}

async function exerciseMobileMenu(page) {
  const menu = page.locator('.mobile-menu');
  const summary = menu.locator('summary');
  assert.ok(await summary.isVisible());
  assert.ok((await summary.textContent()).trim() || await summary.getAttribute('aria-label'));
  const nav = menu.getByRole('navigation', { name: /\S/ });
  const links = menu.locator('nav a');
  assert.equal(await menu.evaluate(node => node.open), false);
  assert.equal(await nav.count(), 0, 'closed navigation hidden from accessibility tree');
  await summary.press('Enter');
  assert.equal(await nav.count(), 1);
  await page.keyboard.press('Tab');
  assert.ok(await links.first().evaluate(node => node === document.activeElement));
  await page.keyboard.press('Escape');
  assert.equal(await menu.evaluate(node => node.open), false);
  assert.ok(await summary.evaluate(node => node === document.activeElement), 'Escape restores menu focus');
  await summary.click();
  await menu.locator('a[href="#film"]').click();
  assert.equal(new URL(page.url()).hash, '#film');
  assert.equal(await menu.evaluate(node => node.open), false);
}

async function exerciseTheme(page) {
  const toggle = page.getByRole('switch', { name: 'Dark theme', exact: true });
  assert.equal(await toggle.count(), 1);
  assert.equal(await toggle.getAttribute('aria-checked'), 'true');
  assert.equal(await toggle.getAttribute('title'), 'Switch to light theme');
  const initialBox = await toggle.boundingBox();
  assert.ok(initialBox.width >= 44 && initialBox.height >= 44, 'the icon has a full touch target');
  const headingType = await page.locator('#hero-heading').evaluate(async heading => {
    await document.fonts.ready;
    return {
      loaded: [...document.fonts].some(face => face.family === 'Instrument Sans' && face.status === 'loaded'),
      runs: [heading, ...heading.querySelectorAll('*')].map(node => {
        const style = getComputedStyle(node);
        return { family: style.fontFamily.split(',')[0].replace(/["']/g, ''), style: style.fontStyle };
      }),
    };
  });
  assert.equal(headingType.loaded, true, 'the self-hosted heading font loaded');
  for (const run of headingType.runs) assert.deepEqual(run, { family: 'Instrument Sans', style: 'normal' });
  const colors = () => page.locator('body').evaluate(node => {
    const style = getComputedStyle(node);
    return [style.backgroundColor, style.color];
  });
  const darkColors = await colors();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark', 'dark theme is the default even under light system preference');
  await page.emulateMedia({ colorScheme: 'light' });
  await twoFrames(page);
  assert.equal(await toggle.getAttribute('aria-checked'), 'true', 'system light preference does not override dark default');
  assert.deepEqual(await colors(), darkColors, 'default dark palette holds under light system preference');
  await toggle.press('Space');
  assert.equal(await toggle.getAttribute('aria-checked'), 'false');
  assert.equal(await toggle.getAttribute('title'), 'Switch to dark theme');
  await twoFrames(page);
  const lightColors = await colors();
  assert.notDeepEqual(lightColors, darkColors, 'Space switches to the explicit light palette');
  assert.deepEqual(await toggle.boundingBox(), initialBox, 'the icon reserves the same space');
  assert.equal(await toggle.locator('.eclipse-shadow').evaluate(node => getComputedStyle(node).transitionDuration), '0s', 'reduced motion is immediate');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.getElementById('theme-toggle').getAttribute('aria-checked') === 'false');
  assert.deepEqual(await colors(), lightColors, 'explicit light choice survives reload');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await toggle.press('Enter');
  assert.equal(await toggle.getAttribute('aria-checked'), 'true');
  assert.equal(await toggle.getAttribute('title'), 'Switch to light theme');
  const moving = toggle.locator('.eclipse-shadow');
  assert.ok(await moving.evaluate(node => parseFloat(getComputedStyle(node).transitionDuration)) > 0, 'motion-enabled switch animates');
  await page.emulateMedia({ colorScheme: 'light' });
  assert.equal(await toggle.getAttribute('aria-checked'), 'true', 'system changes respect the saved override');
  const peer = await page.context().newPage();
  try {
    await peer.goto(base.href, { waitUntil: 'domcontentloaded' });
    await peer.getByRole('switch', { name: 'Dark theme', exact: true }).click();
    await page.waitForFunction(() => document.getElementById('theme-toggle').getAttribute('aria-checked') === 'false');
  } finally {
    await peer.close();
  }
}

async function exerciseHistory(page, evidence) {
  const tab = page.getByRole('tab').nth(2);
  await tab.click();
  await activeTab(page, tab);
  const modeHash = new URL(page.url()).hash;
  await page.locator('.hero-actions a[href="#workflows"]').click();
  assert.equal(new URL(page.url()).hash, '#workflows');
  await page.goBack();
  await page.waitForURL(url => url.hash === modeHash);
  await activeTab(page, tab);
  await page.goForward();
  await page.waitForURL(url => url.hash === '#workflows');
  await page.goto(new URL(modeHash, base).href);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await activeTab(page, tab);

  // A fresh mobile deep link may scroll vertically to its fragment. The
  // selected tab must be visible there and image decode must leave it there.
  const lastHash = await page.getByRole('tab').last().getAttribute('href');
  await page.setViewportSize(PHONE);
  await page.goto('about:blank');
  await visit(page, lastHash);
  await twoFrames(page);
  const lastTab = page.getByRole('tab').last();
  await activeTab(page, lastTab);
  const position = await geometry(page);
  const visibility = await tabVisibility(lastTab);
  assert.ok(['left', 'right', 'top', 'bottom'].every(edge => visibility[edge] >= -PIXEL),
    `mobile deep link must reveal the selected tab: ${JSON.stringify(visibility)}`);
  await measureImage(page);
  await twoFrames(page);
  const settled = await geometry(page);
  near(settled.scroll.y, position.scroll.y, 'mobile deep link holds its vertical scroll');
  near(settled.scroll.x, position.scroll.x, 'mobile deep link holds its horizontal scroll');
  evidence.push({ hash: lastHash, visibility, position: position.scroll, settled: settled.scroll });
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
  const opener = page.locator(`${PANEL} .open-image`);
  assert.equal(await dialog.count(), 1);
  assert.equal(await opener.count(), 1);
  const url = page.url();
  const historyLength = await page.evaluate(() => history.length);
  const assertHistoryUnchanged = async () => {
    assert.equal(page.url(), url, 'modal leaves the underlying URL unchanged');
    assert.equal(await page.evaluate(() => history.length), historyLength, 'modal creates no history entry');
  };
  await opener.press('Enter');
  await dialog.waitFor({ state: 'visible' });
  await assertHistoryUnchanged();
  assert.equal(await page.getByRole('dialog').count(), 1);
  assert.ok(await dialog.evaluate(node => node.contains(document.activeElement)), 'initial focus is inside modal');
  const image = dialog.locator('img');
  await image.waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.querySelector('#image-dialog img')?.naturalWidth > 0);
  assert.equal(await image.evaluate(img => img.currentSrc), await page.locator(IMAGE).evaluate(img => img.currentSrc));

  const focus = () => dialog.evaluate(node => ({
    inside: node.contains(document.activeElement),
    documentFocused: document.hasFocus(),
    element: document.activeElement?.tagName,
  }));
  await page.keyboard.press('Tab');
  const afterTab = await focus();
  if (!afterTab.inside) {
    // Native dialogs may pass Tab to browser chrome at the end of the cycle.
    assert.ok(!afterTab.documentFocused && afterTab.element === 'BODY', `Tab reached the underlying page: ${JSON.stringify(afterTab)}`);
    await page.keyboard.press('Tab');
    assert.ok((await focus()).inside, 'Tab from browser chrome returns to the dialog');
  }
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.ok(await opener.evaluate(node => node === document.activeElement), 'Escape restores trigger focus');
  await assertHistoryUnchanged();

  const close = dialog.locator('button.close-image');
  const zoom = dialog.locator('button.zoom-image');
  const stageId = await zoom.getAttribute('aria-controls');
  assert.ok(stageId, 'zoom identifies its controlled image region');
  const stage = dialog.getByRole('region').and(dialog.locator(`[id="${stageId}"]`));
  await opener.scrollIntoViewIfNeeded();
  const pageOffset = await page.evaluate(() => ({ x: scrollX, y: scrollY }));
  await opener.click();
  await dialog.waitFor({ state: 'visible' });
  await assertHistoryUnchanged();

  async function assertFit() {
    assert.equal(await zoom.getAttribute('aria-pressed'), 'false');
    const result = await stageGeometry(stage);
    assert.equal(result.fit, 'contain');
    assert.deepEqual(result.offsets, { x: 0, y: 0 });
    assert.deepEqual(result.overflow, { width: 0, height: 0 });
    assert.ok(Object.values(result.edges).every(edge => edge >= -PIXEL), 'fit image stays within the stage');
    return result;
  }

  const fit = await assertFit();
  await zoom.press('Space');
  assert.equal(await zoom.getAttribute('aria-pressed'), 'true');
  assert.equal(await stage.getAttribute('tabindex'), '0', 'scroll region can receive keyboard focus');
  const actual = await stageGeometry(stage);
  for (const axis of ['width', 'height']) {
    near(actual.image[axis], actual.natural[axis], `actual pixels image ${axis}`);
    near(actual.extent[axis], actual.natural[axis], `actual pixels scroll extent ${axis}`);
    assert.ok(actual.overflow[axis] > 0, `actual pixels pannable along ${axis}`);
  }

  const awaitCorner = end => page.waitForFunction(({ stageId, end, tolerance }) => {
    const node = document.getElementById(stageId);
    const x = end ? node.scrollWidth - node.clientWidth : 0;
    const y = end ? node.scrollHeight - node.clientHeight : 0;
    return Math.abs(node.scrollLeft - x) <= tolerance && Math.abs(node.scrollTop - y) <= tolerance;
  }, { stageId, end, tolerance: PIXEL });
  await stage.hover();
  await page.mouse.wheel(-actual.natural.width * 2, -actual.natural.height * 2);
  await awaitCorner(false);
  const topLeft = await stageGeometry(stage);
  near(topLeft.edges.left, 0, 'native left edge is reachable');
  near(topLeft.edges.top, 0, 'native top edge is reachable');
  await page.mouse.wheel(actual.natural.width * 2, actual.natural.height * 2);
  await awaitCorner(true);
  const bottomRight = await stageGeometry(stage);
  near(bottomRight.edges.right, 0, 'native right edge is reachable');
  near(bottomRight.edges.bottom, 0, 'native bottom edge is reachable');
  assert.deepEqual(bottomRight.page, pageOffset, 'native scrolling preserves the underlying page scroll');
  await stage.focus();
  await page.keyboard.press('Home');
  await page.waitForFunction(id => document.getElementById(id).scrollTop === 0, stageId);
  assert.deepEqual(await page.evaluate(() => ({ x: scrollX, y: scrollY })), pageOffset, 'keyboard panning stays within the modal');

  await zoom.click();
  const returned = await assertFit();
  assert.deepEqual(returned.image, fit.image, 'returning to fit restores the initial rendered size');
  await zoom.click();
  assert.equal(await zoom.getAttribute('aria-pressed'), 'true');
  await close.click();
  await dialog.waitFor({ state: 'hidden' });
  assert.ok(await opener.evaluate(node => node === document.activeElement), 'Close restores the image opener focus');
  assert.deepEqual(await page.evaluate(() => ({ x: scrollX, y: scrollY })), pageOffset);
  await assertHistoryUnchanged();

  await opener.press('Enter');
  await assertFit();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.ok(await opener.evaluate(node => node === document.activeElement), 'new opener retains its own focus');
  return { afterTab, fit, actual, topLeft, bottomRight, historyLength };
}

async function exerciseNoScript(page) {
  const ids = await page.locator('[id]').evaluateAll(nodes => nodes.map(node => node.id));
  for (const id of ANCHORS) assert.equal(ids.filter(value => value === id).length, 1, `old anchor #${id}`);
  const tabs = page.locator(MODES);
  assert.equal(await tabs.count(), 6);
  for (let index = 0; index < 6; index++) {
    const link = tabs.nth(index);
    const hash = await link.getAttribute('href');
    await link.click();
    assert.equal(new URL(page.url()).hash, hash);
    assert.ok(await page.locator(hash).isVisible(), `static modality ${hash}`);
  }
  await page.locator('.mobile-menu summary').click();
  await page.locator('.mobile-menu a[href="#film"]').click();
  assert.equal(new URL(page.url()).hash, '#film');
  assert.equal(await page.locator('#film img.volume-loop[src$=".jpg"]').count(), 2);
  assert.equal(await page.locator('#volume-motion').isVisible(), false);
  const instructions = page.locator('loci-connection ol li');
  assert.equal(await instructions.count(), 6, 'six readable fallback steps');
  for (const step of await instructions.all()) assert.ok(await step.isVisible());
  await page.locator('footer a[href="examples.html#specimen"]').click();
  assert.equal(page.url(), new URL('examples.html#specimen', base).href);
  assert.ok(await page.locator('#specimen-fallback').isVisible());
  assert.equal(await page.locator('#specimen-z').isDisabled(), true);
}

async function exerciseFilms(page, evidence) {
  const film = page.locator('#film');
  assert.equal(await film.count(), 1);
  const videos = film.locator('video[data-tour-film]');
  assert.equal(await videos.count(), 2);
  const sections = new Set();
  const sources = new Set();
  for (let index = 0; index < 2; index++) {
    const video = videos.nth(index);
    await video.scrollIntoViewIfNeeded();
    const initial = await video.evaluate(node => {
      const section = node.closest('section');
      return {
        section: [...document.querySelectorAll('section')].indexOf(section),
        name: node.getAttribute('aria-label') || node.getAttribute('aria-labelledby'),
        controls: node.controls,
        autoplay: node.autoplay,
        paused: node.paused,
        time: node.currentTime,
        poster: node.poster,
      };
    });
    assert.ok(initial.section >= 0 && initial.name && initial.controls && initial.poster, JSON.stringify(initial));
    assert.ok(!initial.autoplay && initial.paused && initial.time === 0, JSON.stringify(initial));

    const clip = film.locator('.clip').nth(index);
    await clip.getByRole('button', { name: /^Play film/ }).press('Space');
    await page.waitForFunction(index => {
      const node = document.querySelectorAll('#film video[data-tour-film]')[index];
      return !node.paused && node.currentTime > 0 && node.videoWidth > 0;
    }, index);
    const playing = await video.evaluate(node => ({
      src: node.currentSrc, width: node.videoWidth, height: node.videoHeight, duration: node.duration,
    }));
    assert.ok(Number.isFinite(playing.duration) && playing.duration > 0, JSON.stringify(playing));
    await clip.getByRole('button', { name: /^Pause film/ }).press('Enter');
    await page.waitForFunction(index => document.querySelectorAll('#film video[data-tour-film]')[index].paused, index);
    sections.add(initial.section);
    sources.add(playing.src);
    evidence.push({ initial, playing });
  }
  assert.equal(sections.size, 2, 'microfilms occupy distinct sections');
  assert.equal(sources.size, 2, 'microfilms use distinct, playable sources');
}

async function exerciseDiagram(page, reducedMotion) {
  const diagram = page.locator('loci-connection');
  const steps = diagram.getByRole('group').getByRole('button');
  assert.equal(await steps.count(), 6);
  assert.equal(await diagram.getByRole('button', { name: /^(Play|Pause|Replay)\b/ }).count(), 0);

  const activeIndex = () => steps.evaluateAll(nodes => nodes.findIndex(node => node.getAttribute('aria-current') === 'step'));
  const descriptions = new Set();
  async function readStep(index) {
    const selected = steps.nth(index);
    assert.equal(await activeIndex(), index);
    assert.equal(await diagram.locator('[aria-current="step"]').count(), 1);
    assert.equal(await selected.getAttribute('tabindex'), '0');
    assert.equal(await diagram.locator('button[tabindex="0"]').count(), 1);
    const caption = diagram.locator('[id="' + await selected.getAttribute('aria-controls') + '"]');
    const description = (await caption.locator('p').innerText()).trim();
    assert.ok(description);
    assert.equal([...new Intl.Segmenter('en', { granularity: 'sentence' }).segment(description)].length, 1, description);
    descriptions.add(description);
  }
  await diagram.scrollIntoViewIfNeeded();
  await page.mouse.move(1, 1);
  await steps.first().focus();
  await readStep(0);
  for (let i = 1; i < 6; i++) {
    await page.keyboard.press('ArrowRight');
    assert.ok(await steps.nth(i).evaluate(button => button === document.activeElement));
    await readStep(i);
  }
  assert.equal(descriptions.size, 6);
  for (const [key, expected] of [['ArrowRight', 0], ['ArrowLeft', 5], ['Home', 0], ['End', 5]]) {
    await page.keyboard.press(key);
    assert.equal(await activeIndex(), expected);
  }
  // The page clock controls the auto-step timeout. IntersectionObserver still uses a real viewport.
  const now = Date.now();
  await page.clock.install({ time: new Date(now) });
  await page.clock.pauseAt(new Date(now + 100));
  await steps.first().evaluate(button => { button.focus(); button.blur(); });
  await page.clock.fastForward(1799);
  assert.equal(await activeIndex(), 0, 'current step holds for the full reading interval');
  await page.clock.fastForward(1);
  assert.equal(await activeIndex(), reducedMotion ? 0 : 1, 'in-view auto-step at 1.8 seconds');
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  assert.equal(await diagram.evaluate(node => node.getBoundingClientRect().top >= innerHeight), true);
  // Wait for the browser's asynchronous intersection update before advancing application time.
  await page.locator('loci-connection:not([data-running])').waitFor({ state: 'attached' });
  await page.clock.fastForward(3600);
  assert.equal(await activeIndex(), reducedMotion ? 0 : 1, 'off-screen diagram holds the last selected step');
}

async function exerciseVolumeMotion(page, reducedMotion, evidence) {
  const loads = [];
  page.on('request', request => {
    if (/\/media\/volume-tour\/(mri|ipsc)\.webp$/.test(new URL(request.url()).pathname)) loads.push(request.url());
  });
  await visit(page);
  const loops = page.locator('#film img.volume-loop');
  const control = page.locator('#volume-motion');
  assert.equal(await loops.count(), 2);
  assert.equal(await loops.first().evaluate(node => node.getBoundingClientRect().top > innerHeight), true);
  await twoFrames(page);
  assert.deepEqual(loads, [], 'motion assets stay off the network outside the viewport');
  async function expectFrames(extension) {
    await page.waitForFunction(ext => [...document.querySelectorAll('#film img.volume-loop')].every(img =>
      img.complete && img.naturalWidth === 1240 && img.naturalHeight === 711 && img.currentSrc.endsWith('.' + ext)), extension);
    const files = await loops.evaluateAll(nodes => nodes.map(img => new URL(img.currentSrc).pathname.split('/').pop()));
    assert.deepEqual(files, ['mri.' + extension, 'ipsc.' + extension]);
  }
  await page.locator('#film .volume-pair').scrollIntoViewIfNeeded();
  await control.waitFor({ state: 'visible' });
  await expectFrames(reducedMotion ? 'jpg' : 'webp');
  if (reducedMotion) assert.deepEqual(loads, [], 'reduced motion begins with posters only');
  await control.click();
  await expectFrames(reducedMotion ? 'webp' : 'jpg');
  await control.press('Space');
  await expectFrames(reducedMotion ? 'jpg' : 'webp');
  if (!reducedMotion) {
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await page.waitForFunction(() => [...document.querySelectorAll('#film img.volume-loop')].every(img => img.src.endsWith('.jpg')));
    await page.locator('#film .volume-pair').scrollIntoViewIfNeeded();
    await expectFrames('webp');
  }
  assert.equal(new Set(loads).size, 2);
  evidence.push({ reducedMotion, files: [...new Set(loads)], resolution: [1240, 711] });
}

async function exerciseMeasurement(page, evidence) {
  const response = await page.request.get(new URL('media/measurement/facts.json', base).href);
  assert.ok(response.ok());
  const { observations } = await response.json();
  assert.deepEqual(observations.map(row => row.label), [1, 2, 3, 4, 5, 6]);
  await visit(page, '#workflows');
  const pills = page.locator('#measurement-pills [role="radio"]');
  await page.locator('.quant-figure').scrollIntoViewIfNeeded();
  await pills.first().waitFor({ state: 'visible' });
  const mask = page.locator('#measurement-mask');
  assert.equal(await pills.count(), observations.length);
  assert.equal(await page.locator('#measurement-pills [role="radio"][aria-checked="true"]').getAttribute('data-mask-id'), '4');
  for (const row of observations) {
    const id = String(row.label);
    const pill = page.locator(`#measurement-pills [role="radio"][data-mask-id="${id}"]`);
    await pill.click();
    assert.equal(await pill.getAttribute('aria-checked'), 'true');
    await page.waitForFunction(id => {
      const img = document.getElementById('measurement-mask');
      const labelsImg = document.getElementById('labels-selected-mask');
      return img.complete && img.naturalWidth === 256 && img.currentSrc.endsWith('/object-' + id + '.png')
        && labelsImg && labelsImg.complete && labelsImg.naturalWidth === 256 && labelsImg.currentSrc.endsWith('/object-' + id + '.png');
    }, id);
    const text = (await page.locator('#measurement-readout').innerText()).replace(/[,\u00A0\u202F]/g, '');
    assert.match(text, new RegExp('\\b(?:object|mask)\\s*#?'+id+'\\b', 'i'));
    assert.ok(text.includes(row.mean_raw.toFixed(2)), text);
    assert.match(text, new RegExp('\\b'+row.pixels+'\\s*pixels?\\b', 'i'));
    assert.equal(/touches the crop edge/i.test(text), row.touches_crop_edge);
    assert.equal(row.sum_raw / row.pixels, row.mean_raw);
    const painted = await mask.evaluate(img => {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d'); ctx.drawImage(img, 0, 0);
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let visible = 0;
      for (let offset = 3; offset < pixels.length; offset += 4) if (pixels[offset]) visible++;
      const box = img.getBoundingClientRect(), background = img.parentElement.querySelector('img').getBoundingClientRect();
      return { width: canvas.width, height: canvas.height, visible, offsets: ['x', 'y', 'width', 'height'].map(key => box[key] - background[key]) };
    });
    assert.deepEqual(painted, { width: 256, height: 256, visible: row.pixels, offsets: [0, 0, 0, 0] });
    evidence.push({ id, text, painted });
  }
  await page.locator('#measurement-pills [role="radio"][data-mask-id="6"]').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.locator('#measurement-pills [role="radio"][aria-checked="true"]').getAttribute('data-mask-id'), '1', 'radiogroup ArrowRight wraps to Object 1');
}

async function exerciseComparison(page, evidence) {
  const sources = {
    dense: ['cell-field/raw.webp', 'cell-field/labels.webp', 1024, 704],
    cellpose: ['models/cellpose-sam-v2/original.webp', 'models/cellpose-sam-v2/overlay.webp', 924, 624],
    puma: ['models/puma-tissue-cpu/original.webp', 'models/puma-tissue-cpu/overlay.webp', 1024, 1024],
    stardist: ['models/stardist-2d-versatile-fluo/original.webp', 'models/stardist-2d-versatile-fluo/overlay.webp', 640, 512],
  };
  await visit(page, '#review');
  const tab = id => page.locator('.wipe-tab[data-wipe-id="' + id + '"]');
  const state = () => page.evaluate(() => ({
    tab: document.querySelector('.wipe-tab[aria-pressed="true"]')?.dataset.wipeId,
    files: ['wipe-before','wipe-after'].map(id => {
      const img = document.getElementById(id);
      return [img.src, img.currentSrc, img.naturalWidth, img.naturalHeight, img.alt];
    }),
    label: document.getElementById('wipe-label-right').innerText,
    caption: document.getElementById('wipe-caption').innerText,
  }));
  const assertPair = async id => {
    const [before, after, width, height] = sources[id];
    await page.waitForFunction(id => document.querySelector('.wipe-tab[aria-pressed="true"]')?.dataset.wipeId === id, id);
    await page.waitForFunction(([before, after]) => [before, after].every((suffix, i) => {
      const img = document.getElementById(i ? 'wipe-after' : 'wipe-before');
      return img.complete && img.naturalWidth && img.currentSrc.endsWith('/' + suffix);
    }), [before, after]);
    const current = await state();
    assert.equal(await page.locator('.wipe-tab[aria-pressed="true"]').count(), 1);
    assert.ok(current.label.trim() && current.caption.trim());
    for (const [index, file] of [before, after].entries()) {
      const [src, visible, w, h, alt] = current.files[index];
      assert.equal(src, new URL('media/' + file, base).href);
      assert.equal(visible, src);
      assert.deepEqual([w, h], [width, height]);
      assert.ok(alt.trim());
    }
    const views = await page.locator('#wipe-before, #wipe-after').evaluateAll(images => images.map(img => {
      const box = img.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height, fit: getComputedStyle(img).objectFit };
    }));
    const [original, overlay] = views;
    for (const key of ['x', 'y', 'width', 'height']) near(overlay[key], original[key], id + ' registered ' + key);
    assert.equal(overlay.fit, original.fit);
    if (!['contain', 'scale-down'].includes(original.fit)) {
      near(original.height, original.width * height / width, id + ' entire field in view');
    }
    evidence.push(current);
    return current;
  };
  assert.deepEqual(await page.locator('.wipe-tab').evaluateAll(nodes => nodes.map(n => n.dataset.wipeId)), Object.keys(sources));
  await page.locator('#wipe-stage').scrollIntoViewIfNeeded();
  const startingPair = await assertPair('dense');
  // Hold the decoded PUMA overlay after the real decoder succeeds. The source pair
  // and its metadata must not switch while the partner image is still pending.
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
    assert.deepEqual(await state(), startingPair, 'source, overlay and caption remain paired until both images decode');
    await tab('stardist').click();
    await assertPair('stardist');
  } finally { await page.evaluate(() => window.wipeDecodeProbe.release()); }
  await twoFrames(page);
  assert.equal((await state()).tab, 'stardist', 'a late decoder cannot restore a superseded selection');
  await tab('puma').click();
  await assertPair('puma');
  for (const id of ['cellpose','stardist','dense']) { await tab(id).click(); await assertPair(id); }
  await page.locator('#wipe-range').fill('30');
  await page.locator('#wipe-range').dispatchEvent('input');
  assert.equal(await page.locator('#wipe-stage').evaluate(el => el.style.getPropertyValue('--wipe-pos')), '30%');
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

async function exerciseWorkbenchPreview(page) {
  const manifest = await manifestFrom(page);
  const mode = name => page.locator(`[data-wb-mode-btn="${name}"]`);
  const target = id => page.locator(`[data-wb-view="view-${id}"]`);
  const displayed = page.locator('#specimen-displayed-z');
  await visit(page, 'workbench.html#modular-studio');
  await page.locator('#specimen[data-specimen-state="ready"]').waitFor();
  assert.equal(await displayed.innerText(), 'Z' + manifest.sections[manifest.initialSectionIndex].zIndex);
  const initial = await pixels(page);
  const channels = page.locator('#specimen-channel-list input');
  await channels.first().uncheck();
  const hidden = await pixels(page);
  assert.notEqual(hidden, initial);
  await mode('detach-display').click();
  assert.equal(await pixels(page), hidden, 'reparenting keeps the rendered stack');
  await page.locator('.wb-float-display #specimen-z').press('ArrowRight');
  const z = manifest.sections[manifest.initialSectionIndex + 1].zIndex;
  await page.waitForFunction(z => document.querySelector('#specimen-displayed-z').textContent === 'Z' + z, z);
  const changed = await pixels(page);
  assert.notEqual(changed, hidden);
  await mode('multi-window').click();
  assert.ok(await target(1).locator(specimenCanvas).isVisible());
  await page.locator('#wb-pin-toggle').click();
  await target(2).click();
  assert.ok(await channels.first().isVisible(), 'controls remain pinned to the fluorescence view');
  await page.locator('#wb-pin-toggle').click();
  assert.equal(await page.locator('#wb-target-view-id').innerText(), 'View 2');
  assert.ok(await channels.first().isHidden(), 'MRI capture cannot show fluorescence controls');
  await mode('docked').click();
  await page.locator('[data-wb-source="slide"]').click();
  assert.ok(await channels.first().isHidden(), 'slide capture cannot show fluorescence controls');
  assert.ok(await page.locator(specimenCanvas).isHidden());
  await page.locator('[data-wb-source="ipsc"]').click();
  assert.equal(await pixels(page), changed, 'the same Z plane and channels return');
  assert.equal(await channels.first().isChecked(), false);

  await mode('focus').click();
  const facts = await page.request.get(new URL('media/measurement/facts.json', base).href);
  assert.ok(facts.ok());
  const { observations } = await facts.json();
  const rows = await page.locator('.wb-mini-table tbody tr').evaluateAll(rows =>
    rows.map(row => [...row.cells].map(td => td.innerText)));
  assert.deepEqual(rows, observations.map(row => [
    String(row.label), row.pixels.toLocaleString('en-US'), row.mean_raw.toFixed(2), row.touches_crop_edge ? 'Yes' : 'No',
  ]));

  // Cross-check the mock window against the independent full-size viewer.
  const slider = await specimenReady(page, manifest);
  assert.equal(await pixels(page), initial);
  await channels.first().uncheck();
  assert.equal(await pixels(page), hidden);
  await slider.press('ArrowRight');
  await page.waitForFunction(z => document.querySelector('#specimen-displayed-z').textContent === 'Z' + z, z);
  assert.equal(await pixels(page), changed);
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
  assert.notEqual(full, original, 'successfully selected section updates actual pixels');

  const channels = page.locator('#specimen-channels').getByRole('checkbox');
  assert.equal(await channels.count(), manifest.channels.length);
  for (let index = 0; index < manifest.channels.length; index++) {
    const channel = channels.nth(index);
    assert.equal(await channel.isChecked(), true);
    await channel.press('Space');
    assert.equal(await channel.isChecked(), false);
  }
  const allOff = await page.locator(specimenCanvas).evaluate(canvas => {
    const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    return data.every((byte, index) => byte === (index % 4 === 3 ? 255 : 0));
  });
  assert.ok(allOff, 'all channels off yields opaque black');
  await channels.first().press('Space');
  const oneChannel = await pixels(page);
  assert.notEqual(oneChannel, full);
  await page.locator('#specimen-reset').click();
  assert.equal(await channels.and(page.locator(':checked')).count(), manifest.channels.length);
  assert.equal(await pixels(page), full, 'restoring all channels recovers the same pixels');
  assert.equal((await page.locator(displayZ).innerText()).trim(), `Z${next.zIndex}`);
  evidence.push({ z: next.zIndex, micrometres, original, full, oneChannel });
}

async function assertFallback(page, projection = false) {
  await page.locator('#specimen[data-specimen-state="fallback"]').waitFor();
  assert.equal(await page.locator('#specimen-z').isDisabled(), true);
  for (const channel of await page.locator('#specimen-channels').getByRole('checkbox').all()) {
    assert.equal(await channel.isDisabled(), true);
  }
  assert.equal(await page.locator(specimenCanvas).isVisible(), false);
  const fallback = page.locator('#specimen-fallback');
  await fallback.waitFor();
  await page.waitForFunction(() => document.querySelector('#specimen-fallback').naturalWidth > 0);
  assert.equal((await page.locator(displayZ).innerText()).trim(), projection ? 'Z15–20' : 'Z16');
}

async function exerciseManifestFailure(page) {
  await page.route(specimenRoute, route => route.abort());
  await visit(page, 'examples.html#specimen');
  await assertFallback(page);
}

async function exerciseProjectionFallback(page) {
  const manifest = await manifestFrom(page);
  const manifestUrl = new URL('media/specimen.json', base);
  const paths = [manifest.fallback, manifest.sections[manifest.initialSectionIndex].src];
  for (const path of paths) await page.route(new URL(path, manifestUrl).href, route => route.abort());
  await visit(page, 'examples.html#specimen');
  await assertFallback(page, true);
}

async function exerciseTextureFailure(page, evidence) {
  const manifest = await manifestFrom(page);
  const next = manifest.sections[manifest.initialSectionIndex + 1];
  await page.route(new URL(next.src, new URL('media/specimen.json', base)).href, route => route.abort());
  const slider = await specimenReady(page, manifest);
  const original = await pixels(page);
  const from = (await page.locator(displayZ).innerText()).trim();
  await slider.press('ArrowRight');
  await page.waitForFunction(({ from, to }) => {
    const status = document.querySelector('#specimen-pending').textContent;
    return status.includes(from) && status.includes(to);
  }, { from, to: `Z${next.zIndex}` });
  assert.equal((await page.locator(displayZ).innerText()).trim(), from, 'failed request keeps the last displayed section');
  assert.equal(await pixels(page), original, 'failed request keeps the exact last displayed pixels');
  assert.equal(await slider.isEnabled(), true);
  await slider.press('ArrowLeft');
  await page.waitForFunction(() => !document.querySelector('#specimen-pending').textContent.trim());
  assert.equal(await pixels(page), original);
  evidence.push({ displayed: from, failed: next.zIndex, pixels: original });
}

try {
  if (values.out) await mkdir(values.out, { recursive: true });
  for (const viewport of [NARROW, PHONE, TABLET, DESKTOP]) {
    for (const colorScheme of ['dark', 'light']) {
      const reducedMotion = viewport === NARROW || viewport === TABLET ? 'reduce' : 'no-preference';
      await check(`tabs ${viewport.width} ${colorScheme} ${reducedMotion}`, { viewport, colorScheme, reducedMotion },
        async (page, evidence) => {
          await visit(page);
          await exerciseTabs(page, evidence);
        });
    }
  }
  await check('image decode', { viewport: PHONE, reducedMotion: 'reduce' }, async (page, evidence) => {
    await visit(page);
    await decodeStability(page, evidence);
  });
  await check('mobile menu', { viewport: PHONE, reducedMotion: 'reduce' }, async page => {
    await visit(page);
    await exerciseMobileMenu(page);
  });
  await check('theme', { viewport: DESKTOP, colorScheme: 'light', reducedMotion: 'reduce' }, async page => {
    await visit(page);
    await exerciseTheme(page);
  });
  await check('anchor history', { viewport: DESKTOP, reducedMotion: 'reduce' }, async (page, evidence) => {
    await visit(page);
    await exerciseHistory(page, evidence);
  });
  await check('full-screen image', { viewport: PHONE, reducedMotion: 'reduce' }, async (page, evidence) => {
    await visit(page);
    evidence.push(await exerciseModal(page));
  });
  await check('no JavaScript', { viewport: PHONE, javaScriptEnabled: false, reducedMotion: 'reduce' }, async page => {
    await visit(page, '', { waitForFonts: false });
    await exerciseNoScript(page);
  });
  await check('native microfilms', { viewport: DESKTOP }, async (page, evidence) => {
    await visit(page, 'examples.html#film');
    await exerciseFilms(page, evidence);
  });
  for (const reducedMotion of ['no-preference', 'reduce']) {
    await check(`volume motion ${reducedMotion}`, { viewport: DESKTOP, reducedMotion },
      (page, evidence) => exerciseVolumeMotion(page, reducedMotion === 'reduce', evidence));
    await check(`connection ${reducedMotion}`, { viewport: PHONE, reducedMotion }, async page => {
      await visit(page, '#assistant');
      await exerciseDiagram(page, reducedMotion === 'reduce');
    });
  }
  await check('specimen section and channels', { viewport: DESKTOP }, exerciseSpecimen);
  await check('specimen manifest failure', { viewport: DESKTOP }, exerciseManifestFailure, { expectedResourceFailures: true });
  await check('specimen projection fallback', { viewport: DESKTOP }, exerciseProjectionFallback, { expectedResourceFailures: true });
  await check('specimen texture failure and recovery', { viewport: DESKTOP }, exerciseTextureFailure, { expectedResourceFailures: true });
  await check('trace plot and provenance', { viewport: DESKTOP }, async page => {
    await visit(page, '#workflows');
    await page.locator('#trace-workbench[data-trace-state="ready"]').waitFor();
    assert.equal(await page.locator('#trace-overlay .cell-poly').count(), 38);
    assert.equal(await page.locator('#trace-scatter .plot-dot').count(), 38);
    assert.equal((await page.locator('#receipt-cell-id').innerText()).trim(), 'Cell #18');
    assert.equal((await page.locator('#receipt-nearest').innerText()).trim(), '15.27 µm (Cell #12)');
    await page.locator('#trace-scatter .plot-dot[data-cell-id="4"]').click();
    assert.equal((await page.locator('#receipt-cell-id').innerText()).trim(), 'Cell #4');
    assert.ok((await page.locator('#receipt-area').innerText()).includes('198.60'));
    await page.locator('#trace-workbench .filter-chip[data-filter="gated"]').click();
    assert.equal((await page.locator('#trace-count').innerText()).trim(), '19 of 38 in gate');
  });
  await check('trace selection and calibrated distance', { viewport: PHONE, reducedMotion: 'reduce' }, async page => {
    await visit(page);
    await page.locator('.hero-journeys a[href="#workflows"]').click();
    await page.locator('#trace-workbench[data-trace-state="ready"]').waitFor();
    const record = await page.request.get(new URL('media/measurement/colony-cells.json', base).href);
    assert.ok(record.ok());
    const { cells, pitchUm } = await record.json();
    const selected = async id => {
      for (const view of ['#trace-overlay', '#trace-scatter']) {
        const current = page.locator(view + ' [tabindex="0"]');
        assert.equal(await current.count(), 1);
        assert.equal(await current.getAttribute('aria-pressed'), 'true');
        assert.equal(Number(await current.getAttribute('data-cell-id')), id);
      }
      const cell = cells.find(c => c.id === id);
      const neighbor = cells.find(c => c.id === cell.nearestId);
      const line = await page.locator('.trace-distance').evaluate(el =>
        ['x1', 'y1', 'x2', 'y2'].map(key => Number(el.getAttribute(key))));
      assert.deepEqual(line, [cell.cx, cell.cy, neighbor.cx, neighbor.cy]);
      const length = Math.hypot(line[0] - line[2], line[1] - line[3]) * pitchUm;
      assert.equal(length.toFixed(4), cell.nearestUm.toFixed(4));
      assert.equal((cell.pixels * pitchUm ** 2).toFixed(3), cell.areaUm2.toFixed(3));
      assert.equal(await page.locator('#receipt-cell-id').innerText(), 'Cell #' + id);
    };
    await selected(18);
    await page.locator('#trace-overlay [tabindex="0"]').press('Home');
    await selected(1);
    await page.keyboard.press('ArrowRight');
    await selected(2);
    await page.locator('[data-filter="gated"]').click();
    await selected(1);
    await page.locator('#trace-scatter [tabindex="0"]').press('ArrowRight');
    await selected(3);
    await page.keyboard.press('End');
    await selected(33);
    await page.keyboard.press('ArrowRight');
    await selected(1);
    await page.locator('.hero-journeys a[href="#assistant"]').click();
    assert.equal(new URL(page.url()).hash, '#assistant');
    assert.ok(await page.locator('.agent-example').isVisible());
  });
  await check('mismatched trace field', { viewport: PHONE }, async page => {
    await page.route('**/media/measurement/colony-cells.json', async route => {
      const response = await route.fetch();
      const field = await response.json();
      await route.fulfill({ response, json: { ...field, zIndex: field.zIndex + 1 } });
    });
    await visit(page, '#workflows');
    await page.locator('#trace-workbench[data-trace-state="fallback"]').waitFor();
    assert.ok(await page.locator('.trace-fallback').isVisible());
    assert.ok(await page.locator('.trace-filters').isHidden());
    assert.equal(await page.locator('#trace-workbench [data-cell-id]').count(), 0);
  });
  await check('workbench preview pixels and mask table', { viewport: DESKTOP, reducedMotion: 'reduce' }, exerciseWorkbenchPreview);
  await check('six measured masks', { viewport: DESKTOP }, exerciseMeasurement);
  await check('researcher pages and guide search', { viewport: NARROW }, async page => {
    for (const slug of ['workbench', 'models', 'guide', 'compare', 'updates']) {
      await visit(page, slug + '.html');
      assert.equal(await page.locator('main h1').count(), 1);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), slug + ' overflow');
    }
    await visit(page, 'models.html');
    await page.getByRole('combobox', { name: 'Workflow' }).click();
    await page.locator('#model-route-menu [role="option"][data-value="external"]').click();
    await page.getByLabel('Find a model').fill('organoid');
    assert.equal(await page.locator('.model-entry:visible').count(), 1);
    await page.locator('.model-entry:visible summary').click();
    assert.match(await page.locator('.model-entry:visible details').innerText(), /Track over time/);
    await page.getByLabel('Find a model').fill('zzzz');
    await page.getByRole('button', { name: 'Clear filters' }).click();
    assert.ok(await page.locator('.model-entry:visible').count() >= 15);
    await visit(page, 'guide.html');
    assert.ok(await page.locator('#windows-notes').isVisible(), 'Windows notes section is present');
    const chatTrigger = page.locator('.docs-inline-actions [data-docs-chat-trigger]');
    await chatTrigger.click();
    const gptHref = await page.locator('.docs-inline-actions [data-open-in="chatgpt"]').getAttribute('href');
    assert.match(gptHref, /^https:\/\/chatgpt\.com\/\?hints=search&prompt=Read%20https/, 'ChatGPT link enables web search');
    const geminiHref = await page.locator('.docs-inline-actions [data-open-in="gemini"]').getAttribute('href');
    assert.match(geminiHref, /^https:\/\/gemini\.google\.com\/app\?q=Read%20https/, 'Gemini link opens Gemini with page prompt');
    assert.equal(await page.locator('[data-open-in="t3"]').count(), 0, 'T3 Chat entry removed');
    await chatTrigger.press('Escape');
    const search = page.getByLabel('Search the guide');
    await search.fill('How do I add a scale bar?');
    await page.locator('#guide-results a[href="#calibration"]').click();
    assert.equal(new URL(page.url()).hash, '#calibration');
    assert.ok(await page.locator('#calibration').isVisible());
    await search.fill('zzzz');
    assert.match(await page.locator('#guide-results [role="status"]').innerText(), /No matching topics/);
    await page.getByRole('button', { name: 'Clear', exact: true }).click();
    assert.ok(await page.locator('#first-study').isVisible());

    await visit(page, 'workbench.html');
    assert.equal(await page.locator('#wb-stage-deck').getAttribute('data-wb-mode'), 'docked');
    await page.locator('[data-wb-mode-btn="detach-display"]').click();
    assert.equal(await page.locator('#wb-stage-deck').getAttribute('data-wb-mode'), 'detach-display');
    await page.locator('[data-wb-mode-btn="multi-window"]').click();
    assert.equal(await page.locator('#wb-stage-deck').getAttribute('data-wb-mode'), 'multi-window');
    await page.locator('[data-wb-view="view-2"]').click();
    assert.equal((await page.locator('#wb-target-view-id').innerText()).trim(), 'View 2');
    await page.locator('#wb-pin-toggle').click();
    await page.locator('[data-wb-view="view-1"]').click();
    assert.equal((await page.locator('#wb-target-view-id').innerText()).trim(), 'View 2', 'pinned target strip holds View 2');
    await page.locator('[data-wb-theme-pick="paper"]').click();
    assert.equal(await page.locator('#wb-stage-deck').getAttribute('data-wb-theme'), 'paper');
    await page.locator('[data-wb-mode-btn="focus"]').click();
    assert.equal(await page.locator('#wb-stage-deck').getAttribute('data-wb-mode'), 'focus');

    await visit(page, 'compare.html');
    assert.equal(await page.locator('.cmp-matrix thead th').count(), 7);
    assert.equal(await page.locator('.cmp-versus:visible').count(), 5);
    await page.locator('[data-cmp-filter="imaris"]').click();
    assert.equal(await page.locator('.cmp-versus:visible').count(), 1);
    await page.locator('[data-cmp-filter="all"]').click();
    assert.equal(await page.locator('.cmp-versus:visible').count(), 5);
  });
  if (values.browser === 'chrome') {
    await check('touch swipes between workbench modes', { viewport: PHONE, hasTouch: true, reducedMotion: 'reduce' }, async page => {
      await visit(page, '#modes');
      const cdp = await page.context().newCDPSession(page);
      async function swipe(surface, dx, dy) {
        await surface.scrollIntoViewIfNeeded();
        const box = await surface.boundingBox();
        const x = Math.round(box.x + box.width / 2), y = Math.round(box.y + box.height / 2);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        for (const fraction of [.3, .65, 1]) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx * fraction, y: y + dy * fraction }] });
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      }
      const frame = page.locator(PANEL + ' .workbench-frame');
      const tabs = page.locator('#mode-tabs');
      await swipe(frame, -110, 5);
      await activeTab(page, tabs.getByRole('tab').nth(1));
      await swipe(tabs, 110, 0);
      await activeTab(page, tabs.getByRole('tab').first());
      await swipe(frame, 5, -100);
      await activeTab(page, tabs.getByRole('tab').first());
      assert.equal(await page.locator('dialog[open]').count(), 0);
      await frame.tap();
      assert.ok(await page.getByRole('dialog').isVisible());
    });
  }
  await check('model wipe comparison', { viewport: DESKTOP }, exerciseComparison);
} finally {
  await browser.close();
  if (values.out) {
    await writeFile(resolve(values.out, `${values.browser}-report.json`), JSON.stringify(report, null, 2) + '\n');
  }
}
const passed = report.checks.filter(check => check.passed).length;
assert.ok(report.checks.length, 'no selected checks matched');
console.log(`${passed}/${report.checks.length} showcase checks passed in ${values.browser} ${report.version}`);
if (passed !== report.checks.length) process.exitCode = 1;
