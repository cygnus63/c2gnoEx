// With Playwright and its browsers installed, run: node --test tests/placard-zoom.test.cjs
// Set PLACARD_BROWSER=webkit to run the same cases in WebKit.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { after, before, test } = require('node:test');
const { chromium, webkit } = require('playwright');

const origin = 'http://archive.test';
const root = resolve(__dirname, '..');
const sourceSelector = '#gallery-wall-track > .exhibit-station.is-active > .station-artwork-stage > .wall-label';
const cameraSelector = '#gallery-camera';
const layerSelector = '#placard-sharp-layer';
const closeSelector = '#btn-close-placard';
const engine = process.env.PLACARD_BROWSER || 'chromium';
let browser;

before(async () => { browser = await { chromium, webkit }[engine].launch(); });
after(async () => { await browser?.close(); });

async function openArtworkWall(t, options, theme = 'warm-gallery') {
  const page = await browser.newPage(options);
  const errors = [];
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  await page.addInitScript(preset => localStorage.setItem('archive_theme_preference', preset), theme);
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/preview-data.js') {
      const script = readFileSync(resolve(root, 'preview-data.js'), 'utf8');
      const note = '작품 설명과 촬영 당시의 빛에 대한 기록입니다. '.repeat(100);
      return route.fulfill({
        contentType: 'text/javascript',
        body: `${script}\nwindow.ARCHIVE_PREVIEW[0].stations[0].placard.curatorialNote = ${JSON.stringify(note)};`
      });
    }
    if (url.pathname === '/') return route.fulfill({ path: resolve(root, 'index.html') });
    if (/^\/(assets|css|js)\/[\w./-]+$/.test(url.pathname)) {
      return route.fulfill({ path: resolve(root, url.pathname.slice(1)) });
    }
    return route.fulfill({ status: 404 });
  });
  await page.goto(origin);
  const enter = page.locator('#btn-enter-exhibition');
  if (options.hasTouch) await enter.tap();
  else await enter.click();
  await page.locator('body.view-gallery').waitFor();
  const wall = page.locator('.scrubber-tick').nth(2);
  if (options.hasTouch) await wall.tap();
  else await wall.click();
  await page.waitForFunction(() => !document.querySelector('#gallery-wall-track').getAnimations().length);
  await page.locator(sourceSelector).waitFor();
  return page;
}

async function pauseWall(page, target) {
  await page.locator('#gallery-wall-track').evaluate(async (wall, target) => {
    const [slide] = wall.getAnimations();
    slide.pause();
    await slide.ready;
    let low = 0;
    let high = slide.effect.getTiming().duration;
    const start = new DOMMatrixReadOnly(slide.effect.getKeyframes()[0].transform).m41;
    for (let i = 0; i < 30; i++) {
      const time = (low + high) / 2;
      slide.currentTime = time;
      const x = wall.getBoundingClientRect().x;
      if ((x < target) === (start < target)) low = time;
      else high = time;
    }
  }, target);
}

test('grabbing a moving wall respects both gallery edges', async t => {
  const page = await openArtworkWall(t, { viewport: { width: 1000, height: 740 } });
  const ticks = page.locator('.scrubber-tick');
  const last = await ticks.count() - 1;
  for (const [index, direction] of [[0, 1], [last, -1]]) {
    await ticks.nth(index).click();
    await page.keyboard.press(direction > 0 ? 'ArrowRight' : 'ArrowLeft');
    const edge = -1000 * index;
    await pauseWall(page, edge - direction * 25);
    await page.mouse.move(500, 180);
    await page.mouse.down();
    await page.mouse.move(500 + direction * 180, 180);
    const box = await page.locator('#gallery-wall-track').boundingBox();
    assert.ok(Math.abs(box.x - edge) < 1);
    await page.mouse.up();
    assert.equal(await ticks.nth(index).getAttribute('aria-current'), 'location');
  }
});

test('retargeting at a passing wall brakes before returning and accepts another input', async t => {
  const page = await openArtworkWall(t, { viewport: { width: 1000, height: 740 } });
  const track = page.locator('#gallery-wall-track');
  for (const repeat of [false, true]) {
    await page.locator('.scrubber-tick').last().click();
    await page.locator('.scrubber-tick').first().click();
    await page.keyboard.press('ArrowRight');
    await pauseWall(page, -100);
    await page.keyboard.press('ArrowRight');
    await pauseWall(page, repeat ? -999.999 : -1000);
    const x = await track.evaluate((wall, repeat) => {
      document.querySelector('#btn-wall-prev').click();
      if (repeat) document.querySelector('#btn-wall-next').click();
      const [slide] = wall.getAnimations();
      slide.currentTime = 16;
      return wall.getBoundingClientRect().x;
    }, repeat);
    assert.ok(x < -1005 && x > -1150, String(x));
    await page.waitForFunction(target => {
      const wall = document.querySelector('#gallery-wall-track');
      return !wall.getAnimations().length && Math.abs(wall.getBoundingClientRect().x - target) < 1;
    }, repeat ? -2000 : -1000);
  }
});

async function settledReader(page) {
  await page.waitForFunction(selector => getComputedStyle(document.querySelector(selector)).opacity === '1', layerSelector);
}

async function assertRegistration(page) {
  const states = await page.evaluate(({ sourceSelector, layerSelector }) => {
    const source = document.querySelector(sourceSelector);
    const layer = document.querySelector(layerSelector);
    return [source, layer].map(element => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return {
        box: [x, y, width, height],
        light: getComputedStyle(element).backgroundImage,
        shadow: getComputedStyle(element, '::before').backgroundImage
      };
    });
  }, { sourceSelector, layerSelector });
  const [source, layer] = states;
  assert.ok(layer.box.every((edge, i) => Math.abs(edge - source.box[i]) < 1), JSON.stringify(states));
  assert.equal(layer.light, source.light);
  assert.equal(layer.shadow, source.shadow);
  return source;
}

async function assertReversal(page, reopen) {
  const result = await page.evaluate(async ({ sourceSelector, cameraSelector, layerSelector, closeSelector, reopen }) => {
    const source = document.querySelector(sourceSelector);
    const camera = document.querySelector(cameraSelector);
    const layer = document.querySelector(layerSelector);
    const close = document.querySelector(closeSelector);
    const frame = () => new Promise(requestAnimationFrame);
    const width = camera.getBoundingClientRect().width;
    if (reopen) close.click();
    else source.click();
    const direction = reopen ? -1 : 1;
    let moved = false;
    for (let i = 0; i < 24; i++) {
      await frame();
      if (direction * (camera.getBoundingClientRect().width - width) > 20) {
        moved = true;
        break;
      }
    }
    const interrupted = camera.getAnimations().some(animation => animation.transitionProperty === 'transform');
    if (reopen) source.click();
    else close.click();

    let drift = 0;
    for (let i = 0; i < 24; i++) {
      await frame();
      if (layer.hidden) break;
      const a = source.getBoundingClientRect();
      const b = layer.getBoundingClientRect();
      drift = Math.max(drift, ...['x', 'y', 'width', 'height'].map(key => Math.abs(a[key] - b[key])));
    }
    return { moved, interrupted, drift };
  }, { sourceSelector, cameraSelector, layerSelector, closeSelector, reopen });
  assert.ok(result.moved && result.interrupted, JSON.stringify(result));
  assert.ok(result.drift < 3, JSON.stringify(result));
}

async function swipeDescription(page, surface) {
  if (engine === 'chromium') {
    const { x, y, width, height } = await surface.boundingBox();
    const middle = Math.round(x + width / 2);
    const bottom = Math.round(y + height * 0.8);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart', touchPoints: [{ x: middle, y: bottom }]
    });
    for (let i = 1; i <= 6; i++) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove', touchPoints: [{ x: middle, y: bottom - i * 10 }]
      });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
  } else {
    // Playwright's mobile WebKit supports taps, but does not expose swipe or wheel input.
    await surface.evaluate(el => el.scrollBy(0, 110));
  }
  await page.waitForFunction(selector => document.querySelector(selector).scrollTop > 10, `${layerSelector} .wall-label-surface`);
}

for (const viewport of [{ width: 320, height: 568 }, { width: 430, height: 932 }]) {
  test(`touch placard at ${viewport.width}×${viewport.height}`, async (t) => {
    const theme = viewport.width === 320 ? 'warm-gallery' : 'dark-gallery';
    const page = await openArtworkWall(t, { viewport, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, theme);
    const source = page.locator(sourceSelector);
    const layer = page.locator(layerSelector);
    const surface = layer.locator('.wall-label-surface');
    const close = page.locator(closeSelector);
    const sourceBox = await source.boundingBox();

    await source.tap();
    await settledReader(page);
    const lighting = await assertRegistration(page);
    if (theme === 'warm-gallery') assert.notEqual(lighting.shadow, 'none');
    assert.ok((await layer.boundingBox()).width > sourceBox.width);
    assert.equal(await surface.evaluate(el => getComputedStyle(el).transform), 'none');
    assert.equal(await layer.locator('.caption-description').evaluate(el => getComputedStyle(el).fontSize), '15px');
    const closeBox = await close.boundingBox();
    assert.ok(closeBox.width >= 44 && closeBox.height >= 44);
    await close.tap();
    await layer.waitFor({ state: 'hidden' });
    assert.deepEqual(await source.boundingBox(), sourceBox);

    await assertReversal(page, false);
    await layer.waitFor({ state: 'hidden' });
    await source.tap();
    await settledReader(page);
    await assertReversal(page, true);
    await settledReader(page);
    await assertRegistration(page);

    await swipeDescription(page, surface);
    await page.setViewportSize({ width: viewport.height, height: viewport.width });
    await page.waitForFunction(selector => {
      const rect = document.querySelector(selector).getBoundingClientRect();
      return Math.abs(rect.x + rect.width / 2 - innerWidth / 2) < 1;
    }, layerSelector);
    await settledReader(page);
    await assertRegistration(page);
    assert.ok(await surface.evaluate(el => el.scrollTop > 0));
    assert.equal(await page.evaluate(() => document.activeElement.id), 'placard-sharp-layer');
    assert.ok((await layer.boundingBox()).y >= (await close.boundingBox()).y + closeBox.height);

    await page.touchscreen.tap(10, 10);
    await layer.waitFor({ state: 'hidden' });
    assert.ok(await source.evaluate(el => el === document.activeElement));
    assert.equal(await source.getAttribute('aria-expanded'), 'false');
  });
}

for (const reducedMotion of ['no-preference', 'reduce']) {
  test(`desktop keyboard with ${reducedMotion} motion`, async (t) => {
    const page = await openArtworkWall(t, { viewport: { width: 1280, height: 800 }, reducedMotion });
    const source = page.locator(sourceSelector);
    const layer = page.locator(layerSelector);
    const surface = layer.locator('.wall-label-surface');
    await source.focus();
    await page.keyboard.press('Enter');
    if (reducedMotion === 'reduce') {
      assert.equal(await page.locator(cameraSelector).evaluate(el => el.getAnimations().length), 0);
    }
    await settledReader(page);
    await assertRegistration(page);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'placard-sharp-layer');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-close-placard');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'placard-sharp-layer');
    await page.keyboard.press('End');
    await page.waitForFunction(selector => document.querySelector(selector).scrollTop > 0, `${layerSelector} .wall-label-surface`);
    await page.keyboard.press('Home');
    await page.waitForFunction(selector => document.querySelector(selector).scrollTop === 0, `${layerSelector} .wall-label-surface`);
    await page.keyboard.press('Escape');
    if (reducedMotion === 'reduce') assert.equal(await layer.isHidden(), true);
    await layer.waitFor({ state: 'hidden' });
    assert.ok(await source.evaluate(el => el === document.activeElement));
    assert.equal(await surface.count(), 0);

    const photo = page.locator('#gallery-wall-track > .exhibit-station.is-active > .station-artwork-stage > .artwork-collection > .artwork-panel').first();
    await photo.click();
    await page.locator('#photo-lightbox.is-open').waitFor();
    await page.keyboard.press('Escape');
    assert.ok(await photo.evaluate(el => el === document.activeElement));
  });
}
