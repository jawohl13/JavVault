import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { BrowserRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { usePrefs, useToasts } from '../src/lib/store';
import { screenSize } from './screen';
import { calls, card, idleJob, part, server, state } from './server';

function open(url = '/') {
  window.history.replaceState(null, '', url);
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY, retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <BrowserRouter useTransitions={false}>
        <App />
      </BrowserRouter>
    </QueryClientProvider>,
  );
  return { user: userEvent.setup(), client };
}
async function openTitle(url = '/title/SAVR-271') {
  const r = open(url);
  await screen.findByRole('heading', { name: 'Preview' });
  return r;
}
const cards = () => screen.queryAllByTestId('cover-card').map((c) => c.dataset.id);
const ready = () => screen.findAllByTestId('cover-card');
const posted = (end: string) => calls.filter((c) => c.url.endsWith(end)).map((c) => c.body);
const nextFrame = () => act(() => new Promise<void>((r) => requestAnimationFrame(() => r())));

it('shows a new cover after the old one couldn’t be loaded', async () => {
  const url = (v: number) => ({
    small: `/img/covers/a/s.webp?v=${v}`,
    large: `/img/covers/a/l.webp?v=${v}`,
  });
  state.titles = [card({ id: 'NEW-1', cover: url(1) })];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  window.history.replaceState(null, '', '/');
  render(
    <QueryClientProvider client={client}>
      <BrowserRouter useTransitions={false}>
        <App />
      </BrowserRouter>
    </QueryClientProvider>,
  );
  const picture = () => screen.getByTestId('cover-card').querySelector('img');
  await screen.findByTestId('cover-card');
  fireEvent.error(picture() as HTMLImageElement);
  expect(picture()).toBeNull();
  state.titles = [card({ id: 'NEW-1', cover: url(2) })];
  await act(() => client.invalidateQueries({ queryKey: ['titles'] }));
  await waitFor(() => expect(picture()).toHaveAttribute('src', '/img/covers/a/s.webp?v=2'));
});

describe('library', () => {
  it('shows every title, newest first, with a full accessible name', async () => {
    open();
    await ready();
    expect(cards()).toEqual(['SAVR-271', 'DSVR-101', 'ABC-100']);
    const name = /^SAVR-271 8K ×2 parts SRT subtitles Story SAVR-271 Aoi Test · 2023$/;
    expect(screen.getByRole('link', { name })).toHaveAttribute('href', '/title/SAVR-271');
    expect(document.title).toBe('Library');
  });

  it('keeps every typed character and opens an exact ID with Enter', async () => {
    const { user } = open();
    await ready();
    await user.keyboard('/dsvr101');
    expect(screen.getByLabelText('Search titles')).toHaveValue('dsvr101');
    expect(cards()).toEqual(['DSVR-101']);
    expect(window.location.search).toBe('?q=dsvr101');
    await user.keyboard('{Enter}');
    expect(await screen.findByTestId('detail')).toHaveAccessibleName('DSVR-101');
  });

  it('clears the search with Escape, then leaves the box', async () => {
    const { user } = open('/?q=nothing-like-it');
    expect(await screen.findByText(/Nothing matches/)).toBeVisible();
    const box = screen.getByLabelText('Search titles');
    await user.click(box);
    await user.keyboard('{Escape}');
    expect(cards()).toHaveLength(3);
    await user.keyboard('{Escape}');
    expect(box).not.toHaveFocus();
  });

  it('filters, shows chips and follows Back', async () => {
    const { user } = open();
    await ready();
    await user.click(within(screen.getByTestId('facet-res')).getByLabelText(/6K/));
    expect(cards()).toEqual(['DSVR-101']);
    expect(screen.getByRole('status')).toHaveTextContent('1 of 3 titles');
    act(() => window.history.back());
    await waitFor(() => expect(cards()).toHaveLength(3));
    await user.click(within(screen.getByTestId('facet-res')).getByLabelText(/4K/));
    expect(cards()).toEqual(['ABC-100']);
    await user.click(screen.getByRole('button', { name: 'Remove filter Resolution: 4K' }));
    expect(cards()).toHaveLength(3);
  });

  it('suggests which filter to drop when nothing is left', async () => {
    const { user } = open('/?shelf=Flat&res=8K');
    await user.click(await screen.findByRole('button', { name: 'Remove Flat (1 title)' }));
    expect(cards()).toEqual(['SAVR-271']);
  });

  it('searches inside a long facet and collapses groups', async () => {
    state.titles = Array.from({ length: 12 }, (_, i) =>
      card({ id: `SAVR-${i + 1}`, actresses: [{ id: i, name: `Person ${i}`, ja: null }] }),
    );
    const { user } = open();
    await ready();
    const group = within(screen.getByTestId('facet-actress'));
    expect(group.getAllByRole('checkbox')).toHaveLength(8);
    await user.click(group.getByRole('button', { name: 'Show 4 more' }));
    expect(group.getAllByRole('checkbox')).toHaveLength(12);
    await user.type(group.getByLabelText('Find actress'), 'person 11');
    expect(group.getAllByRole('checkbox')).toHaveLength(1);
    await user.type(group.getByLabelText('Find actress'), 'x');
    expect(group.getByText(/No actress matches/)).toBeVisible();
    await user.click(group.getByRole('button', { name: /Actress/ }));
    expect(group.queryByRole('checkbox')).toBeNull();
  });

  it('sorts and changes size', async () => {
    const { user } = open();
    await ready();
    await user.selectOptions(screen.getByLabelText('Sort by'), 'id');
    expect(cards()).toEqual(['ABC-100', 'DSVR-101', 'SAVR-271']);
    await user.click(screen.getByRole('button', { name: /^Ascending/ }));
    expect(cards()).toEqual(['SAVR-271', 'DSVR-101', 'ABC-100']);
    await user.click(screen.getByLabelText('Large'));
    expect(usePrefs.getState().density).toBe('l');
    await user.keyboard('d');
    expect(usePrefs.getState().density).toBe('s');
    await user.keyboard('f');
    expect(screen.queryByRole('complementary')).toBeNull();
  });

  it('opens filters as a drawer in a narrow window and hands focus back', async () => {
    screenSize.wide = false;
    const { user } = open();
    await ready();
    expect(screen.queryByRole('complementary')).toBeNull();
    await user.click(screen.getByRole('button', { name: /^Filters/ }));
    expect(screen.getByRole('complementary')).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Show 3 titles' }));
    await nextFrame();
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(screen.getByRole('button', { name: /^Filters/ })).toHaveFocus();
  });

  it('moves through the grid with the arrow keys', async () => {
    const { user } = open();
    const [first] = await ready();
    act(() => first?.focus());
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toHaveAttribute('data-id', 'DSVR-101');
    await user.keyboard('{Control>}{End}{/Control}');
    expect(document.activeElement).toHaveAttribute('data-id', 'ABC-100');
  });

  it('scrubs through preview frames after a short rest', async () => {
    const { user } = open();
    const [first] = await ready();
    const cover = first?.firstElementChild as HTMLElement;
    const scrubbed = () => cover.querySelector('img[src*="/img/frames/"]');
    await user.hover(cover);
    await waitFor(() => expect(scrubbed()).not.toBeNull());
    await user.unhover(cover);
    expect(scrubbed()).toBeNull();
  });

  it('blurs everything on B, and Space shows one cover', async () => {
    const { user } = open();
    const [first] = await ready();
    await user.keyboard('b');
    expect(document.documentElement).toHaveAttribute('data-discreet');
    act(() => first?.focus());
    await user.keyboard(' ');
    expect(first?.firstElementChild).toHaveClass('reveal');
    act(() => first?.blur());
    expect(first?.firstElementChild).not.toHaveClass('reveal');
  });

  it('falls back to a text poster when a cover is broken', async () => {
    open();
    const [first] = await ready();
    fireEvent.error(first?.querySelector('img') as HTMLElement);
    expect(first?.querySelector('.leader')).toHaveTextContent('SAVR');
  });

  it('explains an empty library', async () => {
    state.titles = [];
    open();
    expect(await screen.findByText('Your library is empty')).toBeVisible();
  });

  it('can retry after an error', async () => {
    server.use(http.get('*/api/titles', () => HttpResponse.error(), { once: true }));
    const { user } = open();
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await ready()).toHaveLength(3);
  });

  it('reloads the list when the library changed', async () => {
    const { client } = open();
    await ready();
    state.titles = [card({ id: 'NEWVR-1' })];
    state.revision = '2';
    await act(() => client.invalidateQueries({ queryKey: ['status'] }));
    await waitFor(() => expect(cards()).toEqual(['NEWVR-1']));
  });
});

describe('title', () => {
  it('opens over the grid and gives focus back on close', async () => {
    const { user } = open();
    const [first] = await ready();
    await user.click(first as HTMLElement);
    expect(await screen.findByRole('heading', { level: 1, name: 'Story SAVR-271' })).toHaveFocus();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('detail')).toBeNull());
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-id', 'SAVR-271'));
  });

  it('steps through the results with J and K', async () => {
    const { user } = await openTitle();
    await user.keyboard('k');
    expect(screen.getByTestId('detail')).toHaveAccessibleName('DSVR-101');
    await user.keyboard('j');
    expect(screen.getByTestId('detail')).toHaveAccessibleName('SAVR-271');
  });

  it('downloads a playlist where the server can’t start a player', async () => {
    const playlist = '/api/titles/SAVR-271/playlist.m3u8?part=0';
    server.use(
      http.post('*/play', () =>
        HttpResponse.json({ player: 'your video player', startApplied: false, playlist }),
      ),
    );
    const clicked: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push(this.getAttribute('href') ?? '');
    });
    try {
      const { user } = await openTitle();
      await user.keyboard('p');
      expect(await screen.findByText(/Open the downloaded playlist/)).toBeVisible();
      expect(clicked).toEqual([playlist]);
    } finally {
      click.mockRestore();
    }
  });

  it('plays, opens the folder and copies the ID', async () => {
    const { user } = await openTitle();
    await user.keyboard('p');
    expect(await screen.findByText('Opening part 1 in MPC-BE')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Choose what to play' }));
    await user.click(screen.getByRole('button', { name: /Play all parts/ }));
    expect(await screen.findByText('Opening all parts in MPC-BE')).toBeVisible();
    expect(posted('/play')).toEqual([{ index: 0 }, { index: 'all' }]);
    await user.keyboard('o');
    await waitFor(() => expect(posted('/reveal')).toHaveLength(1));
    await user.keyboard('c');
    expect(await screen.findByText('Copied SAVR-271')).toBeVisible();
    expect(await navigator.clipboard.readText()).toBe('SAVR-271');
  });

  it('goes back only once when Close is double-clicked', async () => {
    const { user } = open('/');
    await ready();
    await user.click(within(screen.getByTestId('facet-res')).getByLabelText(/8K/));
    const [first] = await ready();
    await user.click(first as HTMLElement);
    await screen.findByRole('heading', { name: 'Preview' });
    await user.dblClick(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByTestId('detail')).toBeNull());
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(window.location.search).toBe('?res=8K');
  });

  it('gives focus back when the browser goes back', async () => {
    const { user } = open();
    const [first] = await ready();
    await user.click(first as HTMLElement);
    await screen.findByRole('heading', { name: 'Preview' });
    act(() => window.history.back());
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-id', 'SAVR-271'));
  });

  it('starts the player once when P is held down', async () => {
    await openTitle();
    for (let i = 0; i < 5; i++) fireEvent.keyDown(document.body, { key: 'p', repeat: i > 0 });
    await screen.findByText('Opening part 1 in MPC-BE');
    expect(posted('/play')).toHaveLength(1);
  });

  it('leaves nothing of the previous title behind, even with equal file names', async () => {
    const error = vi.spyOn(console, 'error');
    const copy = (n: number, id: string) => part(n, { id, name: 'same.mp4' });
    state.files['SAVR-271'] = [copy(1, 'a'), copy(2, 'b'), copy(3, 'c')];
    const { user } = await openTitle();
    expect(screen.getAllByText('same.mp4')).toHaveLength(3);
    await user.keyboard('k');
    await screen.findByText('SAVR-271-1.mp4');
    expect(screen.queryByText('same.mp4')).toBeNull();
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it('closes the play menu with Escape without closing the title', async () => {
    const { user } = await openTitle();
    await user.click(screen.getByRole('button', { name: 'Choose what to play' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('button', { name: /Play all parts/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Choose what to play' })).toHaveFocus();
    expect(screen.getByTestId('detail')).toBeVisible();
  });

  it('keeps errors on screen until dismissed', async () => {
    const gone = () => HttpResponse.json({ error: 'That file is gone' }, { status: 410 });
    server.use(http.post('*/play', gone));
    const { user } = await openTitle();
    await user.keyboard('p');
    expect(await screen.findByText('That file is gone')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(useToasts.getState().items).toEqual([]);
  });

  it('asks for missing previews', async () => {
    state.files['SAVR-271'] = [part(1, { framesStatus: 'none', frames: [] })];
    await openTitle();
    await waitFor(() => expect(posted('/frames')).toHaveLength(1));
    expect(screen.getByText('No preview yet')).toBeVisible();
  });

  it('waits when another program is making previews, and shows failures', async () => {
    state.job = { ...idleJob, external: true };
    state.files['SAVR-271'] = [
      part(1, { framesStatus: 'none', frames: [] }),
      part(2, { framesStatus: 'failed', framesError: 'decode error', frames: [] }),
    ];
    const { user } = await openTitle();
    expect(await screen.findByText('Waiting for its preview pictures')).toBeVisible();
    expect(screen.getByText('decode error')).toBeVisible();
    expect(posted('/frames')).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(posted('/frames')).toHaveLength(1));
  });

  it('views frames large, plays from one, and returns focus to the last seen', async () => {
    const { user } = await openTitle();
    await user.click(screen.getByAltText('Part 1, frame at 9:35'));
    const viewer = screen.getByRole('dialog', { name: 'Picture viewer' });
    await user.keyboard('{ArrowRight}');
    expect(within(viewer).getByText('Part 2 · 0:25 / 10:00 · frame 1 of 12')).toBeVisible();
    await user.keyboard('p');
    await waitFor(() => expect(posted('/play')).toEqual([{ index: 1, start: 25 }]));
    // Inside the viewer: anything outside a modal dialog is hidden behind it.
    expect(await within(viewer).findByText('Opening part 2 at 0:25 in MPC-BE')).toBeVisible();
    await user.click(within(viewer).getByRole('button', { name: 'Close' }));
    await nextFrame();
    expect(document.activeElement).toHaveAttribute('data-slide', 'f12');
  });

  it('steps through the viewer with a click on either side and with the wheel', async () => {
    const { user } = await openTitle();
    await user.click(screen.getByAltText('Studio picture 1 of 2'));
    const viewer = screen.getByRole('dialog', { name: 'Picture viewer' });
    const next = within(viewer).getByRole('button', { name: 'Next picture' });
    const previous = within(viewer).getByRole('button', { name: 'Previous picture' });
    const at = (n: number) => expect(within(viewer).getByText(`${n} / 2`)).toBeVisible();
    expect(next).toHaveFocus();
    expect(previous).toHaveAttribute('aria-disabled', 'true');
    await user.click(previous); // the first one: nothing happens
    at(1);
    await user.click(next);
    at(2);
    expect(next).toHaveAttribute('aria-disabled', 'true');
    await user.click(previous);
    at(1);
    fireEvent.wheel(viewer, { deltaY: 100, ctrlKey: true });
    fireEvent.wheel(viewer, { deltaY: 30 });
    at(1);
    fireEvent.wheel(viewer, { deltaY: 30 });
    at(2);
    fireEvent.wheel(viewer, { deltaY: -100 }); // too soon after the last step
    at(2);
    await act(() => new Promise((r) => setTimeout(r, 220)));
    fireEvent.wheel(viewer, { deltaY: -100 });
    at(1);
  });

  it('keeps the viewer blurred in discreet mode until asked', async () => {
    usePrefs.setState({ discreet: true });
    const { user } = await openTitle();
    await user.click(screen.getByAltText('Studio picture 1 of 2'));
    await user.click(screen.getByRole('button', { name: 'Show picture' }));
    expect(screen.queryByRole('button', { name: 'Show picture' })).toBeNull();
    await user.keyboard('{End}');
    expect(screen.getByRole('button', { name: 'Show picture' })).toBeVisible();
  });

  it('switches to the full cover', async () => {
    const { user } = await openTitle();
    await user.click(screen.getByRole('button', { name: 'Show full cover' }));
    expect(screen.getByAltText('Front and back cover')).toBeVisible();
  });

  it('filters the library from a genre', async () => {
    const { user } = await openTitle();
    await user.click(screen.getByRole('link', { name: 'Drama' }));
    expect(screen.queryByTestId('detail')).toBeNull();
    expect(screen.getByTestId('applied-chip')).toHaveTextContent('Genre: Drama');
  });

  it('says so when a title does not exist', async () => {
    open('/title/NOPE-1');
    expect(await screen.findByText('Title not found')).toBeVisible();
  });
});

describe('preview sheet', () => {
  it('switches parts, plays the selected frame and hands focus back', async () => {
    const { user } = await openTitle();
    await user.keyboard('s');
    const sheet = await screen.findByTestId('sheet');
    expect(within(sheet).getAllByAltText(/frame at/)).toHaveLength(12);
    // "[" starts a key name in user-event, so "[[" is one "[" and "]" is itself.
    await user.keyboard(']');
    const second = within(sheet).getByRole('tab', { name: 'Part 2' });
    expect(second).toHaveAttribute('aria-selected', 'true');
    act(() => sheet.querySelector<HTMLElement>('[data-frame="0"]')?.focus());
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toHaveAttribute('data-frame', '3');
    await user.keyboard('p');
    await waitFor(() => expect(posted('/play')).toEqual([{ index: 1, start: 175 }]));
    await user.click(within(sheet).getByRole('button', { name: 'Larger pictures' }));
    expect(usePrefs.getState().sheetFit).toBe(false);
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('sheet')).toBeNull();
    expect(document.activeElement).toHaveAttribute('data-part', '2');
  });

  it('follows the viewer into another part', async () => {
    const { user } = open('/title/SAVR-271/sheet/1');
    const sheet = await screen.findByTestId('sheet');
    await user.click(await within(sheet).findByAltText('Part 1, frame at 9:35'));
    await user.keyboard('{ArrowRight}{ArrowRight}');
    const viewer = screen.getByRole('dialog', { name: 'Picture viewer' });
    await user.click(within(viewer).getByRole('button', { name: 'Close' }));
    await nextFrame();
    expect(window.location.pathname).toBe('/title/SAVR-271/sheet/2');
    expect(document.activeElement).toHaveAttribute('data-frame', '1');
  });

  it('moves between part tabs with the arrow keys', async () => {
    const { user } = open('/title/SAVR-271/sheet/1');
    const tab = await screen.findByRole('tab', { name: 'Part 1' });
    act(() => tab.focus());
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Part 2' })).toHaveFocus();
    await user.keyboard('1');
    expect(tab).toHaveAttribute('aria-selected', 'true');
  });
});

describe('rail', () => {
  it('shows the shortcuts without triggering the ones behind', async () => {
    const { user } = await openTitle();
    await user.keyboard('?');
    const dialog = screen.getByRole('dialog', { name: 'Keyboard shortcuts' });
    const close = within(dialog).getByRole('button', { name: 'Close' });
    act(() => close.focus());
    await user.keyboard('{Escape}p');
    expect(screen.getByTestId('detail')).toBeVisible();
    expect(posted('/play')).toEqual([]);
    await user.click(close);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('blurs, and closes a rail popover on an outside click', async () => {
    const { user } = open();
    await ready();
    await user.click(screen.getByRole('button', { name: 'Update' }));
    expect(screen.getByRole('button', { name: 'Update now' })).toBeVisible();
    await user.click(document.body);
    expect(screen.queryByRole('button', { name: 'Update now' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Discreet' }));
    expect(usePrefs.getState().discreet).toBe(true);
  });

  it('marks the queue in the rail while details are being fetched', async () => {
    state.scraper = { queue: ['DSVR-101'], error: null };
    open();
    expect(await screen.findByRole('link', { name: /^Queue ?, getting details$/ })).toBeVisible();
  });

  it('starts an update', async () => {
    const { user } = open();
    await ready();
    await user.click(screen.getByRole('button', { name: 'Update' }));
    expect(screen.getByText('2 videos still need previews.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Update now' }));
    await waitFor(() => expect(posted('/sync')).toEqual([{ forcePrune: false }]));
  });

  it('shows progress and can stop', async () => {
    const progress = { step: 'Making previews', done: 3, total: 9, warnings: ['One note'] };
    state.job = { ...idleJob, running: 'sync', ...progress };
    const { user } = open();
    await user.click(await screen.findByRole('button', { name: 'Updating' }));
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '3');
    expect(screen.getByText('1 note')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(posted('/stop')).toHaveLength(1));
  });

  it('shows that a scan is getting on, also without knowing how long it takes', async () => {
    const scan = { step: 'Scanning library', done: 1250, total: 0, current: 'completed/Pack' };
    state.job = { ...idleJob, running: 'sync', ...scan };
    const { user } = open();
    await user.click(await screen.findByRole('button', { name: 'Updating' }));
    expect(screen.getByRole('progressbar', { name: 'Scanning library' })).not.toHaveAttribute(
      'aria-valuenow',
    );
    expect(screen.getByText('1,250 files')).toBeVisible();
    expect(screen.getByText('completed/Pack')).toBeVisible();
  });

  it('asks twice before removing a large part of the library', async () => {
    state.job = { ...idleJob, refused: '40 of 60 titles are missing', summary: 'Done' };
    const { user } = open();
    await ready();
    await user.click(screen.getByRole('button', { name: 'Update' }));
    expect(screen.getByText('40 of 60 titles are missing')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Remove the missing titles' }));
    expect(posted('/sync')).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Yes, they really are gone' }));
    await waitFor(() => expect(posted('/sync')).toEqual([{ forcePrune: true }]));
  });
});

it('lets ordinary messages disappear by themselves', () => {
  vi.useFakeTimers();
  try {
    open();
    act(() => useToasts.getState().show('Hello'));
    expect(screen.getByText('Hello')).toBeVisible();
    act(() => vi.advanceTimersByTime(4100));
    expect(screen.queryByText('Hello')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});
