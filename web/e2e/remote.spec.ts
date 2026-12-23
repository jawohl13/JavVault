/**
 * JavVault on a phone or tablet, over the real second server. The address is a name instead of
 * localhost: browsers trust localhost with features that a page on http doesn't get.
 */
import AxeBuilder from '@axe-core/playwright';
import { type Browser, expect, type Page, test } from '@playwright/test';

test.use({ launchOptions: { args: ['--host-resolver-rules=MAP phone.local 127.0.0.1'] } });

const SIZES = {
  phone: { width: 390, height: 844 },
  small: { width: 320, height: 640 },
  sideways: { width: 844, height: 390 },
  tablet: { width: 820, height: 1180 },
  wide: { width: 1180, height: 820 },
} as const;

let base = '';
let pin = '';

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage();
  await page.goto('/settings#headset');
  await page.getByRole('checkbox', { name: /Phones and tablets/ }).check();
  pin = (await page.getByTestId('headset-pin').textContent()) ?? '';
  const address = (await page.getByTestId('phone-address').textContent()) ?? '';
  base = `http://phone.local:${/:(\d+)$/.exec(address)?.[1]}`;
  await expect(page.getByTestId('remote-qr')).toBeVisible();
  await page.close();
});

/** Problems on the page, and requests a phone has no business making. */
const problems: string[] = [];
test.beforeEach(() => {
  problems.length = 0;
});

async function device(browser: Browser, size: keyof typeof SIZES, signIn = true): Promise<Page> {
  const context = await browser.newContext({
    viewport: SIZES[size],
    hasTouch: true,
    isMobile: true,
    baseURL: base,
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('response', (r) => {
    if (r.status() >= 400 && r.status() !== 401) problems.push(`${r.status()} ${r.url()}`);
  });
  page.on('request', (r) => {
    const { pathname } = new URL(r.url());
    const ok =
      /^\/(api\/(session|status|titles|video|subtitles|discreet)|img|assets|title)(\/|$)/.test(
        pathname,
      ) || /^\/([\w-]+\.\w+)?$/.test(pathname);
    if (!ok || /\/(play|frames|reveal)$/.test(pathname.replace(/^\/title.*/, ''))) {
      problems.push(`asked for ${pathname}`);
    }
  });
  if (signIn) {
    await page.goto('/');
    await page.getByTestId('pin-input').fill(pin);
    await page.getByRole('button', { name: 'Sign in' }).tap();
    await expect(page.getByTestId('toolbar')).toBeVisible();
  }
  return page;
}

const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

async function noAxeProblems(page: Page) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Number.POSITIVE_INFINITY)
        .map((a) => a.finished.catch(() => undefined)),
    ).then(() => undefined),
  );
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
  ).toEqual([]);
}

/** Everything that can be tapped is big enough to hit. */
const tooSmall = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('button, a[href], select, label:has(input)')]
      .filter((e) => e.checkVisibility() && !e.closest('[inert]'))
      .map((e) => ({ e, r: e.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 0 && (r.height < 40 || r.width < 40))
      .map(({ e, r }) => `${e.textContent?.slice(0, 30)} ${r.width}×${r.height}`),
  );

test('signs in with the PIN, after a wrong one', async ({ browser }, info) => {
  const page = await device(browser, 'phone', false);
  await page.goto('/title/SAVR-271');
  await expect(page).toHaveTitle('Library');
  expect(await page.evaluate(() => window.isSecureContext)).toBe(false);
  await noAxeProblems(page);
  await page.getByTestId('pin-input').fill('000000');
  await page.getByRole('button', { name: 'Sign in' }).tap();
  await expect(page.getByTestId('pin-error')).toContainText('That PIN isn’t right');
  await page.screenshot({ path: info.outputPath('pin.png') });
  await page.getByTestId('pin-input').fill(pin);
  await page.getByRole('button', { name: 'Sign in' }).tap();
  // The page that was asked for.
  await expect(page.getByTestId('detail')).toContainText('SAVR-271');
  await page.reload();
  await expect(page.getByTestId('detail')).toContainText('SAVR-271');
  expect(problems).toEqual([]);
  await page.context().close();
});

for (const size of Object.keys(SIZES) as (keyof typeof SIZES)[]) {
  test(`fits: ${size}`, async ({ browser }, info) => {
    const page = await device(browser, size);
    const shot = (name: string) => page.screenshot({ path: info.outputPath(`${name}.png`) });
    // VR titles only show when asked for.
    await expect(page.getByRole('radio', { name: /^Standard, 1 title/ })).toBeChecked();
    await expect(page.getByTestId('cover-card')).toHaveCount(1);
    await page.getByText('VR', { exact: true }).tap();
    await expect(page.getByTestId('cover-card').nth(1)).toBeVisible();
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    expect(await tooSmall(page)).toEqual([]);
    if (size === 'phone' || size === 'small') {
      const top = (await page.getByTestId('cover-card').first().boundingBox())?.y ?? 999;
      expect(top).toBeLessThan(200);
    }
    if (size === 'phone' || size === 'sideways') {
      expect((await page.getByTestId('toolbar').boundingBox())?.height).toBe(64);
    }
    const nav = page.getByRole('navigation', { name: 'Main' });
    for (const name of ['Library', 'Actresses', 'Discreet', 'More']) {
      await expect(nav.getByText(name, { exact: true })).toBeInViewport({ ratio: 1 });
    }
    await noAxeProblems(page);
    await shot('library');

    await nav.getByRole('link', { name: 'Actresses' }).tap();
    await expect(page.getByTestId('actress-card').first()).toBeVisible();
    await expect(page).toHaveTitle('Library');
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    await noAxeProblems(page);
    await shot('actresses');

    await page.goto('/title/SAVR-271');
    await expect(page.getByTestId('play-here')).toBeVisible();
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    expect(await tooSmall(page)).toEqual([]);
    await noAxeProblems(page);
    await shot('title');
    expect(problems).toEqual([]);
    await page.context().close();
  });
}

test('Back closes one thing at a time', async ({ browser }, info) => {
  const page = await device(browser, 'phone');
  await page.getByText('VR', { exact: true }).tap();
  // Filters chosen in the panel stay when Back closes it.
  await page.getByRole('button', { name: 'Filters' }).tap();
  const sheet = page.getByTestId('filters-sheet');
  await sheet.getByRole('button', { name: 'Actress' }).tap();
  await sheet.getByText('Aoi Test').tap();
  await expect(sheet.getByRole('button', { name: /^Show \d+ titles$/ })).toBeVisible();
  await noAxeProblems(page);
  await page.screenshot({ path: info.outputPath('filters.png') });
  await page.goBack();
  await expect(sheet).toHaveCount(0);
  await expect(page).toHaveURL(/actress=1/);
  await expect(page.getByTestId('actress-band')).toBeVisible();

  await page.getByRole('button', { name: 'Sort and size' }).tap();
  await page.getByText('ID', { exact: true }).tap();
  await page.screenshot({ path: info.outputPath('sort.png') });
  await page.getByTestId('sort-sheet').getByRole('button', { name: 'Close' }).tap();
  await expect(page.getByTestId('sort-sheet')).toHaveCount(0);
  await expect(page).toHaveURL(/sort=id/);

  await page.getByRole('searchbox').fill('SAVR-271');
  await page.getByTestId('cover-card').filter({ hasText: 'SAVR-271' }).tap();
  await page.getByRole('button', { name: /^All \d+ pictures of part 1$/ }).tap();
  await page
    .getByTestId('part-sheet')
    .getByRole('button', { name: /Frame at/ })
    .nth(2)
    .tap();
  const viewer = page.getByRole('dialog', { name: 'Picture viewer' });
  await expect(viewer).toContainText('frame 3 of');
  await noAxeProblems(page);
  await page.screenshot({ path: info.outputPath('viewer.png') });
  await page.goBack();
  await expect(viewer).toHaveCount(0);
  await expect(page.getByTestId('part-sheet')).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId('part-sheet')).toHaveCount(0);
  await expect(page.getByTestId('detail')).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId('detail')).toHaveCount(0);
  await expect(page).toHaveURL(/actress=1/);
  expect(problems).toEqual([]);
  await page.context().close();
});

test('swipes through pictures', async ({ browser }) => {
  const page = await device(browser, 'phone');
  await page.goto('/title/SAVR-271');
  await page.locator('[data-slide="f0"]').tap();
  const viewer = page.getByRole('dialog', { name: 'Picture viewer' });
  await expect(viewer).toContainText('frame 1 of');
  const cdp = await page.context().newCDPSession(page);
  const swipe = async (x1: number, x2: number) => {
    const at = (x: number) => [{ x, y: 400 }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(x1) });
    for (let i = 1; i <= 20; i++) {
      await page.waitForTimeout(16);
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: at(x1 + ((x2 - x1) * i) / 20),
      });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(300); // Edge drops a tap that comes sooner than a thumb can
  };
  await swipe(300, 80);
  await expect(viewer).toContainText('frame 2 of');
  await swipe(80, 300);
  await expect(viewer).toContainText('frame 1 of');
  await viewer.getByRole('button', { name: 'Close' }).tap();
  await expect(viewer).toHaveCount(0);
  expect(problems).toEqual([]);
  await page.context().close();
});

test('plays one eye of a VR video, and says so when it can’t', async ({ browser }, info) => {
  const page = await device(browser, 'phone');
  // The player stays dark in a light theme.
  await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('jav-vr-prefs') ?? '{"state":{},"version":1}');
    saved.state.theme = 'yotsuba-b';
    localStorage.setItem('jav-vr-prefs', JSON.stringify(saved));
  });
  await page.goto('/title/SAVR-271');
  await page.getByTestId('play-here').tap();
  const player = page.getByTestId('player');
  const video = page.locator('video');
  const now = () => video.evaluate((v: HTMLVideoElement) => v.currentTime);
  await expect.poll(now).toBeGreaterThan(0.3);
  await expect(page).toHaveTitle('Library');

  // The left half is red, the right half is blue: no blue may be seen.
  const stage = await page.getByTestId('player-stage').boundingBox();
  const eye = await page.locator('.player-eye').boundingBox();
  const picture = await video.boundingBox();
  expect(eye?.width).toBeCloseTo(stage?.width ?? 0, 0);
  expect(eye?.height).toBeCloseTo(eye?.width ?? 0, 0);
  expect(picture?.width).toBeCloseTo(2 * (eye?.width ?? 0), 0);
  expect(picture?.x).toBeCloseTo(eye?.x ?? 0, 0);
  await page.screenshot({ path: info.outputPath('player.png') });
  await noAxeProblems(page);
  await page.getByTestId('player-view').tap();
  expect((await page.locator('.player-eye').boundingBox())?.height).toBeCloseTo(
    stage?.height ?? 0,
    0,
  );

  // The controls go away by themselves, and a tap brings them back.
  const controls = page.getByTestId('player-controls');
  await expect(controls).toHaveAttribute('data-visible', 'false', { timeout: 6000 });
  await page.touchscreen.tap(195, 200);
  await expect(controls).toHaveAttribute('data-visible', 'true');

  await page.setViewportSize(SIZES.sideways);
  await page.getByTestId('player-play').tap();
  await expect(player.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('player-sideways.png') });
  expect(await sideways(page)).toBeLessThanOrEqual(0);

  // Part 2 of the made-up library isn't a real video.
  await page.getByTestId('player-part').tap();
  await player.getByRole('button', { name: /^Part 2/ }).tap();
  await expect(page.getByTestId('cant-play')).toBeVisible();
  await expect(page.getByTestId('open-vlc')).toHaveAttribute('href', /^(vlc|intent)/);
  await noAxeProblems(page);
  await page.screenshot({ path: info.outputPath('cant-play.png') });
  await page.goBack();
  await expect(player).toHaveCount(0);
  await expect(page.getByTestId('detail')).toBeVisible();
  expect(problems).toEqual([]);
  await page.context().close();
});

test('discreet: blurs, starts silent, and signing out forgets everything', async ({ browser }) => {
  const page = await device(browser, 'phone');
  await page.getByRole('button', { name: 'Discreet' }).tap();
  const blurred = () =>
    page
      .locator('img.pic')
      .last() // the open title comes after the library behind it
      .evaluate((e) => getComputedStyle(e).filter.includes('blur'));
  await expect.poll(blurred).toBe(true);
  // Also when the browser emptied the page's own storage.
  await page.waitForFunction(() => document.documentElement.hasAttribute('data-discreet-kept'));
  await page.evaluate(() => localStorage.clear());
  await page.goto('/title/FLAT-100');
  await expect(page.getByTestId('play-here')).toBeVisible();
  await expect.poll(blurred).toBe(true);
  await page.getByRole('button', { name: 'Show pictures' }).tap();
  await expect.poll(blurred).toBe(false);
  await page.getByTestId('play-here').tap();
  await expect(page.getByRole('button', { name: 'Sound on' })).toBeVisible();
  expect(await page.locator('video').evaluate((v: HTMLVideoElement) => v.muted)).toBe(true);
  await page.getByRole('button', { name: 'Close' }).tap();
  await page.getByRole('button', { name: 'Back', exact: true }).tap();

  await page.getByRole('button', { name: 'More' }).tap();
  await page.getByRole('radio', { name: 'Yotsuba B' }).check();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'yotsuba-b');
  await noAxeProblems(page);
  await page.getByTestId('sign-out').tap();
  await expect(page.getByTestId('pin-form')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('jav-vr-places'))).toBeNull();
  expect(problems).toEqual([]);
  await page.context().close();
});

test('keeps its place when turned, and asks again after a new PIN', async ({
  browser,
  page: pc,
}) => {
  const page = await device(browser, 'phone');
  await page.getByText('VR', { exact: true }).tap();
  await page.locator('main').evaluate((m) => m.scrollTo({ top: 8500 })); // near the end: sideways the list is much shorter;
  const visible = () =>
    page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('[data-testid="cover-card"]')]
        .filter((e) => {
          const r = e.getBoundingClientRect();
          return r.bottom > 80 && r.top < window.innerHeight;
        })
        .map((e) => e.dataset.id),
    );
  await expect.poll(async () => (await visible()).length).toBeGreaterThan(1);
  const [first] = await visible();
  await page.setViewportSize(SIZES.sideways);
  await expect.poll(visible).toContain(first);
  await page.setViewportSize(SIZES.phone);
  await expect.poll(visible).toContain(first);
  await page.setViewportSize(SIZES.sideways);

  await pc.goto('/settings#headset');
  await pc.getByRole('button', { name: 'New PIN' }).click();
  await expect(pc.getByTestId('headset-pin')).not.toHaveText(pin);
  pin = (await pc.getByTestId('headset-pin').textContent()) ?? '';
  await page.setViewportSize(SIZES.phone);
  await page.getByTestId('cover-card').nth(2).tap();
  await expect(page.getByTestId('pin-error')).toContainText('the PIN was changed');
  await page.getByTestId('pin-input').fill(pin);
  await page.getByRole('button', { name: 'Sign in' }).tap();
  await expect(page.getByTestId('play-here')).toBeVisible();
  await page.context().close();

  // The code on the PC's screen signs in without a PIN.
  const { url } = await (await pc.request.get('/api/headset/code')).json();
  const other = await device(browser, 'phone', false);
  await other.goto(`/${new URL(url).hash}`);
  await expect(other.getByTestId('toolbar')).toBeVisible();
  await expect(other).toHaveURL(`${base}/`);
  await other.context().close();
});
