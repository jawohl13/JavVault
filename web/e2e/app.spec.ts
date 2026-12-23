import os from 'node:os';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { FIRST_START_PORT } from '../playwright.config';
import { THEMES } from '../src/lib/themes';

const cards = (page: Page) => page.getByTestId('cover-card');
const focused = (page: Page, attr: string) =>
  page.evaluate((a) => document.activeElement?.getAttribute(a) ?? null, attr);

async function noAxeProblems(page: Page) {
  // Entrance animations fade in; let them finish so contrast is measured on the final colours.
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
  const found = violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
  );
  expect(found).toEqual([]);
}

test('browse, search, open, look at frames and play', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));

  await page.goto('/');
  await expect(cards(page).first()).toBeVisible();
  await page.keyboard.press('/');
  await page.keyboard.type('savr271'); // no delay: must not lose keys
  await expect(page.getByLabel('Search titles')).toHaveValue('savr271');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Sample story 271' })).toBeFocused();
  await expect(page.getByRole('heading', { name: 'On disk' })).toBeAttached();

  await page.keyboard.press('s');
  const sheet = page.getByTestId('sheet');
  await expect(sheet.locator('[data-frame] img')).toHaveCount(12);
  await sheet.locator('[data-frame="4"]').click();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('p');
  const toast = page.getByText(/Opening part 1 at .* in MPC-BE/);
  await expect(toast).toBeVisible();
  // Really on top, not just present behind the viewer.
  await toast.click({ trial: true });
  await page.keyboard.press('Escape');
  await expect.poll(() => focused(page, 'data-frame')).toBe('5');
  await page.keyboard.press('Escape');
  await expect.poll(() => focused(page, 'data-part')).toBe('1');
  await page.keyboard.press('Escape');
  await expect.poll(() => focused(page, 'data-id')).toBe('SAVR-271');
  expect(problems).toEqual([]);
});

test('the grid only renders what is visible and keeps its place', async ({ page }) => {
  await page.goto('/');
  await cards(page).first().focus();
  await expect(page.getByRole('status')).toHaveText('62 titles');
  expect(await cards(page).count()).toBeLessThan(50);
  await page.keyboard.press('Control+End');
  await expect.poll(() => focused(page, 'data-id')).toMatch(/^[A-Z]+-\d+$/);
  const id = await focused(page, 'data-id');
  const scrollTop = () => page.locator('main').evaluate((m) => m.scrollTop);
  const top = await scrollTop();
  expect(top).toBeGreaterThan(500);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('detail')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect.poll(() => focused(page, 'data-id')).toBe(id);
  expect(await scrollTop()).toBe(top);
});

test('the grid stays reachable with Tab after scrolling', async ({ page }) => {
  await page.goto('/');
  await cards(page).first().focus();
  const main = page.locator('main');
  await main.evaluate((m) => m.scrollTo({ top: m.scrollHeight }));
  await expect(cards(page).last()).toBeInViewport();
  expect(await focused(page, 'data-testid')).toBe('cover-card'); // focus survives scrolling
  await page.getByLabel('Search titles').focus();
  await main.evaluate((m) => m.scrollTo({ top: m.scrollHeight }));
  await expect(page.locator('[data-testid=cover-card][tabindex="0"]')).toHaveCount(1);
  await expect(page.locator('[data-testid=cover-card][tabindex="0"]')).toBeInViewport();
});

test('nothing jumps while the page loads', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { shift: number };
    w.shift = 0;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.shift += (e as unknown as { value: number }).value;
    }).observe({ type: 'layout-shift', buffered: true });
  });
  // Titles that arrive late show the loading state first.
  await page.route('**/api/titles', async (route) => {
    await new Promise((r) => setTimeout(r, 400));
    await route.continue();
  });
  await page.goto('/');
  await expect(cards(page).first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const shift = await page.evaluate(() => (window as unknown as { shift: number }).shift);
  expect(shift).toBeLessThan(0.05);
});

test('opening a title makes its missing previews', async ({ page }) => {
  await page.goto('/title/DSVR-110');
  await expect(page.getByAltText(/^Part 1, frame at/)).toHaveCount(12, { timeout: 20_000 });
});

for (const theme of ['dark', 'light'] as const) {
  test(`no accessibility problems (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => {
      localStorage.setItem('jav-vr-prefs', JSON.stringify({ state: { theme: t }, version: 1 }));
    }, theme);
    await page.goto('/?res=8K');
    await expect(cards(page).first()).toBeVisible();
    await noAxeProblems(page);
    await page.getByRole('button', { name: /^Updat/ }).click();
    await noAxeProblems(page);
    await page.keyboard.press('Escape');
    await page.keyboard.press('?');
    await noAxeProblems(page);
    await page.goto('/title/SAVR-271');
    await expect(page.getByRole('heading', { name: 'On disk' })).toBeAttached();
    await noAxeProblems(page);
    await page.goto('/title/SAVR-271/sheet/1');
    await expect(page.locator('[data-frame] img')).toHaveCount(12);
    await noAxeProblems(page);
    await page.locator('[data-frame="0"]').click();
    await noAxeProblems(page);
    for (const [url, heading] of [
      ['/review', 'Issues'],
      ['/queue', 'Queue'],
      ['/settings', 'Settings'],
      ['/actresses', 'Actresses'],
      ['/?actress=1', 'Aoi Test'],
    ] as const) {
      await page.goto(url);
      await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
      await expect(page.getByText('Loading…')).toHaveCount(0);
      await noAxeProblems(page);
    }
  });
}

for (const { value: theme } of THEMES.slice(3)) {
  test(`no accessibility problems (${theme})`, async ({ page }, info) => {
    await page.addInitScript((t) => {
      localStorage.setItem('jav-vr-prefs', JSON.stringify({ state: { theme: t }, version: 1 }));
    }, theme);
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    // Really there, not only named.
    const icon = await page.locator('link[rel="icon"]').getAttribute('href');
    expect(icon).toBe(`/icon-${theme}.svg`);
    expect((await page.request.get(icon ?? '')).headers()['content-type']).toBe('image/svg+xml');
    await expect(cards(page).first()).toBeVisible();
    await noAxeProblems(page);
    await page.screenshot({ path: info.outputPath('library.png') });
    await page.goto('/title/SAVR-271');
    await expect(page.getByRole('heading', { name: 'On disk' })).toBeAttached();
    await noAxeProblems(page);
    await page.screenshot({ path: info.outputPath('title.png') });
    await page.goto('/title/SAVR-271/sheet/1');
    await page.locator('[data-frame="0"]').click();
    await expect(page.getByRole('dialog', { name: 'Picture viewer' })).toBeVisible();
    await noAxeProblems(page);
    await page.screenshot({ path: info.outputPath('viewer.png') });
    for (const [url, heading] of [
      ['/review', 'Issues'],
      ['/queue', 'Queue'],
      ['/actresses', 'Actresses'],
      ['/settings#appearance', 'Settings'],
    ] as const) {
      await page.goto(url);
      await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
      await expect(page.getByText('Loading…')).toHaveCount(0);
      await noAxeProblems(page);
    }
    await page.screenshot({ path: info.outputPath('settings.png') });
  });
}

test('the index of Settings follows the page, wide and narrow', async ({ page }) => {
  await page.goto('/settings');
  const index = page.getByRole('navigation', { name: 'Settings sections' });
  const now = index.locator('[aria-current="true"]');
  await expect(now).toHaveText('Library folders');
  for (const [width, height] of [
    [1440, 700],
    [420, 800],
  ] as const) {
    await page.setViewportSize({ width, height });
    for (const name of ['Player', 'Appearance', 'Keyboard', 'JavVault’s own data']) {
      await index.getByRole('link', { name }).click();
      const heading = page.getByRole('heading', { level: 2, name });
      await expect(heading).toBeFocused();
      await expect(heading).toBeInViewport({ ratio: 1 });
      await expect(now).toHaveText(name);
      await expect(now).toBeInViewport({ ratio: 1 });
      if (width === 420) {
        // Not under the row that stays on top.
        const row = await index.boundingBox();
        expect((await heading.boundingBox())?.y).toBeGreaterThanOrEqual(
          (row?.y ?? 0) + (row?.height ?? 0),
        );
      }
    }
    // Nothing sticks out sideways.
    expect(await page.locator('main').evaluate((m) => m.scrollWidth - m.clientWidth)).toBe(0);
    await noAxeProblems(page);
  }
});

test('the viewer steps wherever you click, with the arrows beside the picture', async ({
  page,
}, info) => {
  await page.goto('/title/SAVR-271/sheet/1');
  await page.locator('[data-frame="0"]').click();
  const viewer = page.getByRole('dialog', { name: 'Picture viewer' });
  const picture = viewer.locator('img');
  const at = (n: number) => expect(viewer.getByText(`frame ${n} of 12`)).toBeVisible();
  for (const [width, height] of [
    [2000, 746],
    [420, 800],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(picture).toHaveJSProperty('complete', true);
    const pic = await picture.boundingBox();
    const arrow = await viewer
      .getByRole('button', { name: 'Next picture' })
      .locator('span')
      .boundingBox();
    if (!pic || !arrow) throw new Error('not on screen');
    if (width === 2000) expect(Math.abs(arrow.x - (pic.x + pic.width) - 16)).toBeLessThan(2);
    expect(arrow.x + arrow.width).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath(`viewer-${width}.png`) });
    await at(1);
    await page.mouse.click(pic.x + pic.width * 0.7, pic.y + pic.height / 2);
    await at(2);
    await page.mouse.click(5, height / 2);
    await at(1);
  }
  await page.mouse.wheel(0, 100);
  await at(2);
});

test('actresses and headset access', async ({ page }, info) => {
  await page.goto('/actresses');
  const card = page.getByTestId('actress-card').filter({ hasText: 'Aoi Test' });
  await card.click();
  await expect(page.getByTestId('actress-band')).toContainText('Aoi Test');
  await expect(page).toHaveTitle('Library');
  await expect(page.getByRole('status')).toContainText('of');

  // Turn headset access on: the address and the PIN appear, and axe is happy with them.
  await page.goto('/settings#headset');
  const toggle = page.getByRole('checkbox', { name: /Quest headset/ });
  await toggle.check();
  await expect(page.getByRole('img', { name: /^PIN( \d){6}$/ })).toBeVisible();
  await expect(page.getByTestId('headset-status')).toBeVisible();
  await noAxeProblems(page);
  // The rail shows both on every page, and still fits a low window.
  const nav = page.getByRole('navigation', { name: 'Main' });
  await nav.getByRole('button', { name: /^(Headset|Devices)$/ }).click();
  await expect(nav.getByTestId('rail-address-heresphere')).toContainText('/heresphere');
  await expect(nav.getByRole('img', { name: /^PIN( \d){6}$/ })).toBeVisible();
  await noAxeProblems(page);
  await page.screenshot({ path: info.outputPath('headset.png') });
  await page.setViewportSize({ width: 1280, height: 600 });
  // The panel stays inside the window, under its top.
  const panel = await nav.locator('.popover').boundingBox();
  expect(panel?.y).toBeGreaterThanOrEqual(0);
  expect((panel?.y ?? 0) + (panel?.height ?? 0)).toBeLessThanOrEqual(600);
  await page.keyboard.press('Escape');
  expect(await nav.evaluate((n) => n.scrollHeight - n.clientHeight)).toBe(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByText('My own list').click();
  const list = page.getByRole('region', { name: 'Your list' });
  await expect(list.getByRole('listitem')).toHaveCount(5);
  await page.getByText('Actresses', { exact: true }).last().click();
  await page.getByRole('region', { name: 'Add folders' }).getByText('Aoi Test').click();
  await expect(list.getByRole('listitem')).toHaveCount(6);
  // Only the page itself scrolls, never the window with the rail in it.
  for (const name of ['General', 'Shelves', 'Genres']) {
    await page
      .getByRole('region', { name: 'Add folders' })
      .getByText(name, { exact: true })
      .click();
    const moved = await page.evaluate(() =>
      [document.documentElement, document.body, ...document.querySelectorAll('#root, #root > div')]
        .map((e) => e.scrollTop)
        .reduce((a, b) => a + b, 0),
    );
    expect(moved, name).toBe(0);
  }
  await noAxeProblems(page);
  const pin = (await page.getByTestId('headset-pin').textContent()) ?? '';
  const port = Number(
    /:(\d+)$/.exec((await page.getByTestId('headset-address-deovr').textContent()) ?? '')?.[1],
  );

  // What HereSphere would do: log in, list, then stream a few bytes.
  const hs = `http://127.0.0.1:${port}`;
  const lib = await (
    await page.request.post(`${hs}/heresphere`, { data: { username: 'quest', password: pin } })
  ).json();
  expect(lib.access).toBe(1);
  const video = await (await page.request.post(lib.library[0].list[0], { data: {} })).json();
  const part = await page.request.get(video.media[0].sources[0].url, {
    headers: { range: 'bytes=0-9' },
  });
  expect(part.status()).toBe(206);
  await page.reload();
  await expect(page.getByTestId('headset-status')).toContainText('Headset connected');

  await page.getByText(/^Automatic \(\d+\)$/).click();
  await expect(page.getByRole('region', { name: 'Your list' })).toHaveCount(0);
  await page.getByRole('checkbox', { name: /Quest headset/ }).uncheck();
  await expect(page.getByText('Off. Other devices can’t reach JavVault.')).toBeVisible();
});

test('make English subtitles', async ({ page }, info) => {
  const shot = (name: string) => page.screenshot({ path: info.outputPath(`${name}.png`) });
  await page.goto('/settings#subtitles');
  await page.getByTestId('subtitles-switch').check();
  await expect(page.getByText('What it needs')).toBeVisible();
  await page.getByRole('checkbox', { name: /without English/ }).check();
  await expect(page.getByText(/Tick at least one folder/)).toHaveCount(0);
  await noAxeProblems(page);
  await shot('settings');
  await page.getByText('WhisperJAV command: JavVault’s own').click();
  await page.getByRole('button', { name: 'Save command' }).scrollIntoViewIfNeeded();
  await shot('options');

  await page.goto('/');
  await cards(page).first().focus();
  await page.keyboard.press('x');
  const bar = page.getByTestId('select-bar');
  await expect(bar).toBeVisible();
  await cards(page).nth(1).click();
  await cards(page)
    .nth(3)
    .click({ modifiers: ['Shift'] });
  await expect(bar).toContainText('3 titles');
  await cards(page).nth(5).hover();
  await noAxeProblems(page);
  await shot('choosing');
  // The bar takes room of its own: the last title is never under it.
  await page.keyboard.press('Control+End');
  const last = page.locator('[data-testid="cover-card"]:focus');
  await expect(last).toBeVisible();
  const edge = (await bar.boundingBox())?.y ?? 0;
  const card = await last.boundingBox();
  expect((card?.y ?? 0) + (card?.height ?? 0)).toBeLessThanOrEqual(edge);
  await bar.getByRole('button', { name: /^Make \d+ subtitles?$/ }).click();
  await expect(page.getByText(/added to the queue/)).toBeVisible();
  await page.getByRole('button', { name: 'Show queue' }).click();
  await expect(page.getByText(/^Finished\. \d+ videos have new English/).first()).toBeVisible({
    timeout: 20_000,
  });
  await noAxeProblems(page);
  await shot('queue');

  // One title, from its own page.
  await page.goto('/?subs=no');
  await cards(page).first().click();
  const button = page.getByRole('button', { name: 'Make English subtitles' });
  await expect(button).toBeVisible();
  await noAxeProblems(page);
  await shot('title');
  await button.click();
  await expect(page.getByText('English subtitles made.')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('.badge', { hasText: 'English' })).toBeVisible();
  // Off again, for the other tests.
  await page.goto('/settings#subtitles');
  await page.getByTestId('subtitles-switch').click();
  await expect(page.getByTestId('subtitles-switch')).not.toBeChecked();
  await expect(page.getByText('What it needs')).toHaveCount(0);
});

test('show VR, standard or all titles', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('62 titles');
  await page.getByRole('radio', { name: 'All, 62 titles' }).focus();
  await page.keyboard.press('ArrowUp');
  await expect(page.getByRole('status')).toHaveText('1 title');
  await expect(cards(page)).toHaveAttribute('data-id', 'FLAT-100');
  await noAxeProblems(page);
  await page.reload();
  await expect(page.getByRole('status')).toHaveText('1 title');
  await page.keyboard.press('/');
  await page.keyboard.type('sample story 271');
  await expect(page.getByText('1 VR title matches.')).toBeVisible();
  await noAxeProblems(page);
  await page.getByRole('button', { name: 'Show all' }).click();
  await expect(cards(page)).toHaveAttribute('data-id', 'SAVR-271');
  // The rail still fits a low window.
  await page.setViewportSize({ width: 1280, height: 640 });
  const nav = page.getByRole('navigation', { name: 'Main' });
  expect(await nav.evaluate((n) => n.scrollHeight - n.clientHeight)).toBe(0);
});

test('folders and data dialogs', async ({ page }, info) => {
  await page.goto('/settings');
  await page.getByText('Sort menu: opens with').click();
  await page.getByRole('button', { name: 'Move Date added up' }).click();
  await page.getByRole('button', { name: 'Back to the usual order' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('sort.png') });
  await page.getByRole('button', { name: 'Add a folder' }).click();
  const form = page.getByRole('form', { name: 'Add a folder' });
  await form.getByRole('button', { name: 'Browse…' }).click();
  await expect(
    page.getByRole('list', { name: 'Folders' }).getByRole('button').first(),
  ).toBeVisible();
  await noAxeProblems(page);
  await page.keyboard.press('Escape');
  await form.getByLabel('Folder', { exact: true }).fill('C:\\this folder is not there');
  await form.getByRole('button', { name: 'Check' }).click();
  await expect(form.getByRole('alert')).toHaveText('This folder doesn’t exist.');
  await noAxeProblems(page);
  await page.getByRole('button', { name: 'Move…' }).click();
  await expect(page.getByRole('dialog', { name: 'Move JavVault’s data' })).toBeVisible();
  await noAxeProblems(page);
});

test('move the data folder, then go on as before', async ({ page }) => {
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Move…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Move JavVault’s data' });
  const to = path.join(os.tmpdir(), 'javvr-e2e', 'moved', 'data');
  await dialog.getByLabel('New folder').fill(to);
  await dialog.getByRole('button', { name: 'Check' }).click();
  await expect(dialog.getByTestId('move-check')).toBeVisible();
  await noAxeProblems(page);
  await dialog.getByRole('button', { name: 'Move data' }).click();
  await expect(page.getByText(/The old folder is deleted\./)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(to, { exact: true })).toBeVisible();
  await noAxeProblems(page);
  await page.goto('/title/SAVR-271');
  await expect(page.getByAltText('Part 1, frame at 0:25')).toBeVisible();
});

test('fix ID: look the current ID up, confirm it and undo', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));

  // Everything in this made-up library has a clear ID.
  await page.goto('/review');
  await expect(page.getByRole('heading', { name: 'No issues' })).toBeVisible();

  await page.goto('/title/SAVR-271');
  await expect(page.getByRole('heading', { name: 'On disk' })).toBeAttached();
  await page.keyboard.press('e');
  const dialog = page.getByRole('dialog', { name: 'Fix ID' });
  await expect(
    dialog.getByRole('radio', { name: 'SAVR-271 From the file name · key 1' }),
  ).toBeChecked();
  await expect(dialog.getByText('Already in your library')).toBeVisible();
  await noAxeProblems(page);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Fix ID…' })).toBeFocused();

  await page.getByRole('button', { name: 'Fix ID…' }).click();
  await dialog.getByTestId('review-confirm').click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('SAVR-271 confirmed')).toBeVisible();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByText('SAVR-271 confirmed')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: 'Sample story 271' })).toBeVisible();
  expect(problems).toEqual([]);
});

test('works in a narrow window', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 900 });
  await page.goto('/');
  await expect(cards(page).first()).toBeVisible();
  await page.getByRole('button', { name: 'Filters' }).click();
  await noAxeProblems(page);
  await page.getByRole('button', { name: 'Show 62 titles' }).click();
  await expect(page.getByRole('complementary')).toHaveCount(0);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
});

test('first start: choose the title folder and the data folder', async ({ page }, info) => {
  const home = path.join(os.tmpdir(), 'javvr-e2e-first');
  await page.goto(`http://127.0.0.1:${FIRST_START_PORT}/`);
  await expect(page.getByRole('heading', { name: 'Welcome to JavVault' })).toBeVisible();
  const start = page.getByRole('button', { name: 'Start JavVault' });
  await expect(start).toBeDisabled();
  await expect(page.getByLabel('Data folder', { exact: true })).toHaveValue(
    path.join(home, 'app', 'data'),
  );
  await noAxeProblems(page);
  // The suggested folder doesn't exist yet: the picker opens where it will be made.
  await page.getByRole('button', { name: 'Browse…' }).last().click();
  await expect(page.getByRole('dialog').getByText(path.join(home, 'app'))).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByLabel('Title folder').fill(path.join(home, 'lib'));
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('folder-check')).toContainText('64 videos found');
  await page.getByLabel('Data folder', { exact: true }).fill(path.join(home, 'lib', 'data'));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: 'overlaps' })).toBeVisible();
  await page.getByLabel('Data folder', { exact: true }).fill(path.join(home, 'chosen'));
  await page.keyboard.press('Enter');
  await page.getByLabel('JavVault may write on the drive of my titles').check();
  await noAxeProblems(page);
  await page.screenshot({ path: info.outputPath('first-start.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.screenshot({ path: info.outputPath('first-start-narrow.png') });
  await page.setViewportSize({ width: 1440, height: 900 });
  await start.click();
  await expect(cards(page).first()).toBeVisible({ timeout: 20_000 });
  await page.goto(`http://127.0.0.1:${FIRST_START_PORT}/settings`);
  await expect(page.getByText(path.join(home, 'chosen'), { exact: true })).toBeVisible();
  await expect(page.getByTestId('folder-row')).toHaveCount(1);
  await page.screenshot({ path: info.outputPath('settings.png') });
});

test('the grid fills the window again after visiting another page', async ({ page }) => {
  await page.setViewportSize({ width: 1900, height: 900 });
  await page.goto('/');
  await expect(cards(page).first()).toBeVisible();
  const columns = () =>
    cards(page).evaluateAll((all) => {
      const top = all[0]?.getBoundingClientRect().top;
      return all.filter((c) => c.getBoundingClientRect().top === top).length;
    });
  await expect.poll(columns).toBeGreaterThan(6);
  const before = await columns();
  await page.getByRole('link', { name: 'Actresses' }).click();
  await expect(page.getByTestId('actress-card').first()).toBeVisible();
  await page.getByRole('link', { name: 'Library', exact: true }).click();
  await expect(cards(page).first()).toBeVisible();
  expect(await columns()).toBe(before);
  // It follows the scrolling as well.
  await page.locator('main').evaluate((m) => m.scrollTo(0, m.scrollHeight));
  await expect(page.locator('[aria-posinset="62"]')).toBeInViewport();
});

test('the update panel keeps a long folder name inside', async ({ page }) => {
  const current = `completed/${'The.Long.Show.Name.S01-09.1080p.x265 '.repeat(8)}/Season 04/Extras`;
  await page.route('**/api/status', async (route) => {
    const status = await (await route.fetch()).json();
    const scan = { running: 'sync', step: 'Looking for changes', done: 7560, total: 0, current };
    await route.fulfill({ json: { ...status, job: { ...status.job, ...scan } } });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Updating' }).click();
  const stop = page.getByRole('button', { name: 'Stop' });
  const files = page.getByText('7,560 files');
  await expect(files).toBeVisible();
  const panel = page.locator('.popover', { has: stop });
  const edge = await panel.boundingBox();
  for (const inside of [stop, files, page.getByRole('progressbar')]) {
    const box = await inside.boundingBox();
    expect((box?.x ?? 0) + (box?.width ?? 1e6)).toBeLessThan((edge?.x ?? 0) + (edge?.width ?? 0));
  }
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  await page.goto('/queue');
  await expect(page.getByText(/7,560 files/)).toBeVisible();
  const main = page.getByRole('main');
  expect(await main.evaluate((m) => m.scrollWidth <= m.clientWidth)).toBe(true);
});
