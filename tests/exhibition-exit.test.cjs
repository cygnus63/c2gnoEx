// With Playwright installed, run: node --test tests/exhibition-exit.test.cjs
// Set EXIT_BROWSER=webkit to run the same cases in WebKit.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { after, before, test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { chromium, webkit } = require('playwright');

const root = resolve(__dirname, '..');
const origin = 'http://archive.test';
const index = readFileSync(resolve(root, 'index.html'), 'utf8').replace('<head>', '<head><base href="/">');
const sample = { window: {} };
runInNewContext(readFileSync(resolve(root, 'preview-data.js'), 'utf8'), sample);
const exhibitions = sample.window.ARCHIVE_PREVIEW.slice(0, 2).map(exhibition => ({
  ...exhibition,
  tour: [
    { type: 'title', visible: true },
    { type: 'statement', visible: true },
    ...exhibition.stations.map(({ id }) => ({ type: 'artwork', stationId: id, visible: true }))
  ]
}));
const detail = `/exhibitions/${exhibitions[1].slug}`;
const poster = '.poster-card[data-offset="0"] .poster-img';
const engine = process.env.EXIT_BROWSER || 'chromium';
let browser;

before(async () => { browser = await { chromium, webkit }[engine].launch(); });
after(async () => { await browser?.close(); });

async function openPage(t, { path = '/', listReady, ...options } = {}) {
  const page = await browser.newPage(options);
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/' || url.pathname.startsWith('/exhibitions/')) {
      return route.fulfill({ contentType: 'text/html', body: index });
    }
    if (url.pathname === '/api/exhibitions') {
      await listReady;
      return route.fulfill({ json: exhibitions });
    }
    if (url.pathname.startsWith('/api/exhibitions/')) {
      const exhibition = exhibitions.find(item => url.pathname === `/api/exhibitions/${item.slug}`);
      return exhibition ? route.fulfill({ json: exhibition }) : route.fulfill({ status: 404 });
    }
    if (/^\/(assets|css|js)\/[\w./-]+$/.test(url.pathname)) {
      return route.fulfill({ path: resolve(root, url.pathname.slice(1)) });
    }
    return route.fulfill({ status: 404 });
  });
  await page.goto(origin + path);
  return page;
}

async function view(page, name) {
  await page.locator(`body.view-${name}`).waitFor();
}

async function assertArchive(page, opener) {
  await view(page, 'archive');
  assert.equal(new URL(page.url()).pathname, '/');
  assert.deepEqual(await page.evaluate(() => {
    const gallery = document.getElementById('gallery-stage');
    const archive = document.getElementById('archive-stage');
    return [document.activeElement.id, gallery.inert, gallery.getAttribute('aria-hidden'),
      archive.inert, archive.getAttribute('aria-hidden'), EntranceController.animations.length,
      gallery.classList.contains('is-leaving'), archive.classList.contains('is-transitioning')];
  }), [opener, true, 'true', false, 'false', 0, false, false]);
}

async function tracks(page, viewName, targets) {
  await view(page, viewName);
  return page.evaluate(targets => Object.fromEntries(Object.entries(targets).map(([name, [selector, property]]) => {
    const animation = EntranceController.animations.find(({ effect }) =>
      effect.target.matches(selector) && property in effect.getKeyframes()[0]);
    return [name, animation?.effect.getTiming()];
  })), targets);
}

// Exit timing is the entrance timeline mirrored and sped up by this factor.
const EXIT_SPEED = 0.82;
const mirror = timing => ({
  ...timing,
  duration: Math.round(timing.duration * EXIT_SPEED),
  delay: Math.round((1400 - timing.delay - timing.duration) * EXIT_SPEED),
  direction: 'reverse'
});

test('exit pulls back out through the poster, mirroring the entrance', async t => {
  const page = await openPage(t, { viewport: { width: 1280, height: 800 } });
  await page.locator(poster).evaluate(img => img.decode());
  await page.locator('#btn-enter-exhibition').press('Enter');
  const targets = {
    push: ['#archive-stage', 'transform'],
    cut: ['#archive-stage', 'opacity'],
    blur: [poster, 'filter'],
    hud: ['.gallery-hud-top', 'opacity'],
    wall: ['.station-title-wall', 'transform']
  };
  const entrance = await tracks(page, 'entrance', targets);
  await view(page, 'gallery');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'gallery-viewport');
  await page.locator('.scrubber-tick').nth(2).click();
  await page.locator('#btn-back-archive').click();
  targets.wall[0] = '.exhibit-station.is-active .station-artwork-stage';
  const exit = await tracks(page, 'exit', targets);
  for (const name of ['push', 'cut', 'blur', 'hud']) assert.deepEqual(exit[name], mirror(entrance[name]), name);
  // The wall leaves on its own curve, cubic-bezier(0.4, 0.15, 0.75, 0.55) in exit time.
  assert.deepEqual(exit.wall, { ...mirror(entrance.wall), easing: 'cubic-bezier(0.25, 0.45, 0.6, 0.85)' });

  const samples = await page.evaluate(selectors => {
    const wall = document.querySelector(selectors.wall[0]);
    const hud = document.querySelector(selectors.hud[0]);
    const archive = document.getElementById('archive-stage');
    const scale = element => new DOMMatrixReadOnly(getComputedStyle(element).transform).a;
    const opacity = element => Number(getComputedStyle(element).opacity);
    const animations = EntranceController.animations;
    const time = animations[0].currentTime;
    animations.forEach(animation => animation.pause());
    const end = Math.max(...animations.map(animation => animation.effect.getComputedTiming().endTime));
    const result = [0, 160, 400, end].map(currentTime => {
      animations.forEach(animation => { animation.currentTime = currentTime; });
      return { wall: scale(wall), hud: opacity(hud), archive: opacity(archive), zoom: scale(archive) };
    });
    animations.forEach(animation => {
      animation.currentTime = time;
      animation.play();
    });
    return [end, ...result];
  }, targets);
  const [end, start, early, receding, settled] = samples;
  assert.ok(Math.abs(end - 1400 * EXIT_SPEED) < 0.001);
  assert.deepEqual([start.wall, start.hud, start.archive], [1, 1, 0]);
  // The wall starts receding right after the click instead of holding still.
  assert.ok(early.wall < 0.985);
  assert.ok(receding.wall < early.wall);
  assert.deepEqual([receding.hud, receding.archive], [0, 0]);
  assert.ok(receding.zoom > 2);
  assert.deepEqual([settled.archive, settled.zoom], [1, 1]);
  assert.ok(Math.abs(settled.wall - 0.48) < 0.001);
  await assertArchive(page, 'btn-enter-exhibition');
});

test('direct link dissolves to the archive while the archive API is pending', async t => {
  let releaseList;
  const listReady = new Promise(resolve => { releaseList = resolve; });
  const page = await openPage(t, { path: detail, listReady, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await view(page, 'gallery');
  const originalLength = await page.evaluate(() => history.length);
  await page.locator('#btn-back-archive').tap();
  const exit = await tracks(page, 'exit', {
    push: ['#archive-stage', 'transform'],
    cut: ['#archive-stage', 'opacity'],
    wall: ['.station-title-wall', 'transform']
  });
  // Without a poster there is nothing to pull out of, so the archive only fades in.
  assert.equal(exit.push, undefined);
  assert.equal(exit.cut.direction, 'reverse');
  assert.equal(exit.cut.duration, 450 * EXIT_SPEED);
  assert.equal(exit.cut.delay + exit.cut.duration, 1400 * EXIT_SPEED);
  assert.equal(exit.wall.duration, 1400 * EXIT_SPEED);
  assert.equal(exit.wall.direction, 'reverse');
  await assertArchive(page, 'poster-stack-arena');
  assert.equal(await page.evaluate(() => history.length), originalLength);
  releaseList();
  await page.locator(poster).evaluate(img => img.decode());
  assert.equal(await page.locator(poster).getAttribute('src'), exhibitions[1].poster.image);
});

test('Back and Forward interrupt both transitions and restore the exhibition poster', async t => {
  const page = await openPage(t);
  await page.locator(poster).evaluate(img => img.decode());
  await page.locator('#btn-enter-exhibition').click();
  await view(page, 'entrance');
  await page.goBack();
  await view(page, 'exit');
  await page.goForward();
  await view(page, 'gallery');
  assert.equal(await page.evaluate(() => EntranceController.isRunning), false);
  await page.keyboard.press('Escape');
  await view(page, 'exit');
  await page.keyboard.press('Escape');
  await view(page, 'archive');
  await page.locator('#btn-poster-next').press('Enter');
  assert.equal(await page.locator(poster).getAttribute('src'), exhibitions[1].poster.image);
  await page.goForward();
  await view(page, 'gallery');
  await page.goBack();
  await assertArchive(page, 'btn-poster-next');
  assert.equal(await page.locator(poster).getAttribute('src'), exhibitions[0].poster.image);
});

test('reduced motion skips the exit at start and when enabled during the transition', async t => {
  const page = await openPage(t, { reducedMotion: 'reduce' });
  await page.locator(poster).evaluate(img => img.decode());
  await page.locator('#btn-enter-exhibition').press('Enter');
  await view(page, 'gallery');
  await page.locator('#btn-back-archive').click();
  await page.waitForURL(origin + '/');
  assert.equal(await page.evaluate(() => document.body.className), 'view-archive');
  await assertArchive(page, 'btn-enter-exhibition');

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goForward();
  await view(page, 'gallery');
  await page.goBack();
  await view(page, 'exit');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await assertArchive(page, 'btn-enter-exhibition');
});
