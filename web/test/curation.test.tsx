import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { refreshLibrary } from '../src/lib/hooks';
import { usePrefs } from '../src/lib/store';
import { screenSize } from './screen';
import { calls, card, clip, idleJob, reviewItem, state } from './server';

function open(url: string) {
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
const posted = (end: string) => calls.filter((c) => c.url.endsWith(end)).map((c) => c.body);
const decision = () => screen.getByRole('region', { name: 'Decision' });

describe('review', () => {
  it('is reachable from the rail, which counts what is left', async () => {
    const { user } = open('/');
    await user.click(await screen.findByRole('link', { name: /^Issues 1 to check$/ }));
    expect(window.location.pathname).toBe('/review');
    expect(await screen.findByRole('status')).toHaveTextContent('1 title to check');
    expect(document.title).toBe('Issues');
    expect(screen.getByRole('link', { name: /^Issues/ })).toHaveAttribute('aria-current', 'page');
  });

  it('confirms the suggested ID with Enter, and can undo it', async () => {
    const { user } = open('/review');
    await within(await screen.findByRole('region', { name: 'Decision' })).findByText(
      'Found DSVR-101',
    );
    expect(screen.getByTestId('review-reason')).toHaveTextContent('Folder and file disagree');
    expect(posted('/lookup')).toEqual([{ dvdId: 'DSVR-101' }]);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(posted('/identity')).toEqual([{ dvdId: 'DSVR-101' }]));
    expect(await screen.findByText('DSVR-101 confirmed')).toBeVisible();
    expect(await screen.findByRole('heading', { name: 'No issues' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(posted('/api/undo')).toEqual([{ undo: 'undo-DSVR-101' }]));
  });

  it('doesn’t look the ID up again when something else in the library changes', async () => {
    const { client } = open('/review');
    await within(await screen.findByRole('region', { name: 'Decision' })).findByText(
      'Found DSVR-101',
    );
    await act(() => refreshLibrary(client));
    expect(posted('/lookup')).toHaveLength(1);
  });

  it('picks the ID from the folder with a number key and looks it up first', async () => {
    const { user } = open('/review');
    await screen.findByRole('region', { name: 'Decision' });
    await user.keyboard('2');
    expect(await within(decision()).findByText('Found 3DSVR-101')).toBeVisible();
    await user.click(screen.getByTestId('review-confirm'));
    await waitFor(() => expect(posted('/identity')).toEqual([{ dvdId: '3DSVR-101' }]));
    expect(await screen.findByText('Now 3DSVR-101. Getting its details…')).toBeVisible();
  });

  it('takes a typed ID: refuses nonsense, looks it up, then confirms', async () => {
    const { user } = open('/review');
    await screen.findByRole('region', { name: 'Decision' });
    await user.keyboard('e');
    const field = screen.getByRole('textbox', { name: 'ID' });
    expect(field).toHaveFocus();
    await user.keyboard('hello{Enter}');
    expect(screen.getByRole('alert')).toHaveTextContent('doesn’t look like an ID');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    await user.clear(field);
    await user.keyboard('vrkm-1270{Enter}');
    expect(await within(decision()).findByText('Found VRKM-1270')).toBeVisible();
    expect(posted('/identity')).toEqual([]);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(posted('/identity')).toEqual([{ dvdId: 'VRKM-1270' }]));
  });

  it('stops listing a title with H, and skips with S', async () => {
    state.review = [reviewItem(), reviewItem({ id: 'PXVR-248', dvdId: 'PXVR-248', file: 'x.mp4' })];
    const { user } = open('/review');
    await screen.findByRole('region', { name: 'Decision' });
    await user.keyboard('s');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /PXVR-248/ })).toHaveAttribute(
        'aria-current',
        'true',
      ),
    );
    await user.keyboard('h');
    await waitFor(() => expect(posted('/api/titles/PXVR-248/identity')).toHaveLength(1));
    expect(posted('/identity')).toEqual([{ action: 'other' }]);
    expect(await screen.findByText('Won’t list it')).toBeVisible();
  });

  it('moves through the list with the arrow keys', async () => {
    state.review = [reviewItem(), reviewItem({ id: 'PXVR-248', dvdId: 'PXVR-248', file: 'x.mp4' })];
    const { user } = open('/review');
    await screen.findByRole('region', { name: 'Decision' });
    await user.keyboard('{ArrowDown}');
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-id', 'PXVR-248'));
    expect(within(decision()).getByRole('heading', { name: 'x.mp4' })).toBeVisible();
  });

  it('leaves the titles alone while the shortcuts are shown', async () => {
    const { user } = open('/review');
    await screen.findByRole('region', { name: 'Decision' });
    await user.keyboard('?');
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
    await user.keyboard('h2{ArrowDown}');
    expect(posted('/identity')).toEqual([]);
    expect(screen.getByRole('radio', { name: /DSVR-101 From the file name/ })).toBeChecked();
  });

  it('stops asking about a video without an ID with H too', async () => {
    state.review = [
      reviewItem({ id: 'o-abc', kind: 'other', dvdId: null, reason: 'no-id', candidates: [] }),
    ];
    const { user } = open('/review');
    await screen.findByRole('button', { name: /Not JAV, don’t list it/ });
    await user.keyboard('h');
    await waitFor(() => expect(posted('/identity')).toEqual([{ action: 'other' }]));
  });

  it('shows the list and the decision in turn in a narrow window', async () => {
    screenSize.wide = false;
    const { user } = open('/review');
    await user.click(await screen.findByRole('button', { name: /DSVR-101/ }));
    expect(screen.queryByRole('region', { name: 'Titles to check' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'All titles' }));
    expect(screen.getByRole('region', { name: 'Titles to check' })).toBeVisible();
  });
});

describe('fixing a title', () => {
  it('changes the ID from the title page and follows it to its new address', async () => {
    state.titles = [...state.titles, card({ id: 'VRKM-1270' })];
    const { user } = open('/title/SAVR-271');
    await screen.findByRole('heading', { name: 'Preview' });
    await user.keyboard('e');
    const dialog = await screen.findByRole('dialog', { name: 'Fix ID' });
    await within(dialog).findByText('Current ID · key 1');
    await user.click(within(dialog).getByRole('radio', { name: /Another ID/ }));
    await user.keyboard('VRKM-1270{Enter}');
    expect(await within(dialog).findByText('Found VRKM-1270')).toBeVisible();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(window.location.pathname).toBe('/title/VRKM-1270'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(posted('/api/titles/SAVR-271/identity')).toEqual([{ dvdId: 'VRKM-1270' }]);
  });

  it('follows an Undo back to the old address', async () => {
    state.titles = [...state.titles, card({ id: 'VRKM-1270' })];
    const { user } = open('/title/SAVR-271');
    await screen.findByRole('heading', { name: 'Preview' });
    await user.click(screen.getByRole('button', { name: 'Fix ID…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Fix ID' });
    await user.click(within(dialog).getByRole('radio', { name: /Another ID/ }));
    await user.keyboard('VRKM-1270{Enter}');
    await within(dialog).findByText('Found VRKM-1270');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(window.location.pathname).toBe('/title/VRKM-1270'));
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(window.location.pathname).toBe('/title/SAVR-271'));
    expect(await screen.findByText('Undone')).toBeVisible();
  });

  it('gets the details again with R, and says so while it runs', async () => {
    const { user } = open('/title/DSVR-101');
    await screen.findByRole('heading', { name: 'Preview' });
    await user.keyboard('r');
    await waitFor(() => expect(posted('/scrape')).toEqual([{}]));
    state.scraper = { queue: ['DSVR-101'], error: null };
    expect(await screen.findByText('Getting its details…')).toBeVisible();
  });

  it('shows "Getting details…" while the title is being fetched', async () => {
    state.scraper = { queue: ['DSVR-101'], error: null };
    open('/title/DSVR-101');
    expect(await screen.findByRole('button', { name: 'Getting details…' })).toBeDisabled();
  });

  it('lets a title without a jacket use a preview picture as cover', async () => {
    const { user } = open('/title/ABC-100');
    await screen.findByRole('heading', { name: 'Preview' });
    await user.click(screen.getByAltText('Part 1, frame at 2:55'));
    const viewer = screen.getByRole('dialog', { name: 'Picture viewer' });
    await user.click(within(viewer).getByRole('button', { name: 'Use as cover' }));
    await waitFor(() => expect(posted('/cover')).toEqual([{ part: 'part-1', frame: 3 }]));
    expect(await within(viewer).findByText('Cover changed')).toBeVisible();
  });

  it('offers no picture as cover for a title with a real one', async () => {
    const { user } = open('/title/SAVR-271');
    await screen.findByRole('heading', { name: 'Preview' });
    await user.click(screen.getByAltText('Part 1, frame at 2:55'));
    expect(screen.queryByRole('button', { name: 'Use as cover' })).toBeNull();
  });
});

describe('queue', () => {
  it('shows what is left and retries a group', async () => {
    state.queue = {
      waiting: [{ id: 'ABC-001', name: 'ABC-001', status: 'pending', error: null }],
      problems: [
        { id: 'NOP-002', name: 'NOP-002', status: 'not-found', error: null },
        { id: 'ERR-003', name: 'ERR-003', status: 'failed', error: 'Timed out' },
      ],
      previewsWaiting: 2,
      previewsNext: [{ id: 'SAVR-271', name: 'SAVR-271', file: 'a', part: 2, error: null }],
      previewsFailed: [],
    };
    state.scraper = { queue: [], error: 'Couldn’t get details for ERR-003: Timed out' };
    const { user } = open('/queue');
    expect(await screen.findByRole('progressbar', { name: 'Details' })).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t get details for ERR-003');
    expect(screen.getByText('No details found (1)')).toBeVisible();
    expect(screen.getByText('Up next: SAVR-271 part 2')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Get details for 1 title' }));
    await waitFor(() => expect(posted('/queue/details')).toEqual([{ status: 'pending' }]));
    await user.click(screen.getByRole('button', { name: 'Try again for ERR-003' }));
    await waitFor(() => expect(posted('/api/titles/ERR-003/scrape')).toHaveLength(1));
    expect(screen.getByRole('link', { name: 'Fix their IDs in Issues' })).toHaveAttribute(
      'href',
      '/review',
    );
  });

  it('shows the scraper at work and stops it', async () => {
    state.scraper = { queue: ['ABC-001', 'ABC-002'], error: null };
    const { user } = open('/queue');
    expect(await screen.findByText(/and 1 more/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(posted('/queue/stop')).toHaveLength(1));
  });

  it('makes missing previews unless an update is running', async () => {
    const { user } = open('/queue');
    await user.click(await screen.findByRole('button', { name: 'Make the missing ones' }));
    await waitFor(() => expect(posted('/jobs/frames')).toEqual([{ retryFailed: false }]));
    await user.click(screen.getByRole('button', { name: 'Try failed ones again' }));
    await waitFor(() => expect(posted('/jobs/frames')).toHaveLength(2));
  });

  it('shows the running update with a ring in the rail', async () => {
    state.job = { ...idleJob, running: 'frames', step: 'Making previews', done: 1, total: 4 };
    open('/queue');
    // On screen, and once more for screen readers (announced when the step changes).
    expect(await screen.findAllByText('Making previews')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Make the missing ones' })).toBeDisabled();
  });
});

describe('settings', () => {
  it('shows the protected folders and saves the picture count', async () => {
    const { user } = open('/settings');
    expect(await screen.findByText('E:\\movies')).toBeVisible();
    expect(document.title).toBe('Settings');
    const counts = screen.getAllByRole('radio', { name: /^(6|12|24)$/ });
    expect(new Set(counts.map((r) => r.getAttribute('name'))).size).toBe(1);
    await user.click(screen.getByRole('radio', { name: '24' }));
    await waitFor(() => expect(posted('/api/settings')).toEqual([{ framesPerPart: 24 }]));
    expect(await screen.findByText('Saved')).toBeVisible();
    expect(screen.getByRole('radio', { name: '24' })).toBeChecked();
  });

  it('changes the order of the sort menu', async () => {
    const { user } = open('/settings');
    const up = await screen.findByRole('button', { name: 'Move Date added up' });
    await user.click(up);
    expect(screen.getByText('Date added is now number 1 of 6')).toBeInTheDocument();
    // At the top the button does nothing more, but keeps the focus.
    expect(up).toHaveFocus();
    expect(up).toHaveAttribute('aria-disabled', 'true');
    await user.click(up);
    await user.click(screen.getByRole('button', { name: 'Move Title down' }));
    await user.click(screen.getByRole('link', { name: 'Library' }));
    const menu = await screen.findByRole('combobox', { name: /sort/i });
    const names = () =>
      within(menu)
        .getAllByRole('option')
        .map((o) => o.textContent);
    expect(names()).toEqual(['Date added', 'Release date', 'ID', 'Title', 'Size', 'Length']);
    // The library opens with the first choice; another one can still be picked.
    expect(menu).toHaveDisplayValue('Date added');
    expect(window.location.search).toBe('');
    await user.selectOptions(menu, 'release');
    expect(menu).toHaveDisplayValue('Release date');
    expect(window.location.search).toBe('?sort=release.desc');
    await user.selectOptions(menu, 'added');
    expect(window.location.search).toBe('');
    await user.click(screen.getByRole('link', { name: 'Settings' }));
    await user.click(await screen.findByRole('button', { name: 'Back to the usual order' }));
    expect(usePrefs.getState().sortOrder).toEqual([]);
  });

  it('shows what gets details ready, and tries again after a failure', async () => {
    state.helper = { state: 'download', message: 'Downloading…', percent: 42 };
    const { user } = open('/settings');
    expect(await screen.findByRole('progressbar', { name: 'Download' })).toHaveValue(42);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    state.helper = { state: 'failed', message: 'Is this PC online?', percent: null };
    await user.click(await screen.findByRole('button', { name: 'Try again' }, { timeout: 4000 }));
    await waitFor(() => expect(posted('/helper/start')).toHaveLength(1));
  });

  it('tests and saves the FlareSolverr address', async () => {
    const { user } = open('/settings');
    await user.click(await screen.findByText('Advanced'));
    const field = await screen.findByLabelText('FlareSolverr address');
    await user.clear(field);
    await user.type(field, 'http://127.0.0.1:9000/v1');
    await user.click(screen.getByRole('button', { name: 'Test' }));
    expect(await screen.findByText('FlareSolverr answers.')).toBeVisible();
    expect(posted('/settings/test')).toEqual([{ flaresolverrUrl: 'http://127.0.0.1:9000/v1' }]);
    await user.click(screen.getByRole('button', { name: 'Save address' }));
    await waitFor(() =>
      expect(posted('/api/settings')).toEqual([{ flaresolverrUrl: 'http://127.0.0.1:9000/v1' }]),
    );
  });

  it('switches to the Windows player, and to another program', async () => {
    const { user } = open('/settings');
    const select = await screen.findByLabelText('Video player');
    expect(select).toHaveDisplayValue('Always MPC-BE');
    await user.selectOptions(select, 'default');
    // Saved right away.
    await waitFor(() => expect(posted('/api/settings')).toEqual([{ player: { path: null } }]));
    expect(select).toHaveDisplayValue('Windows default (MPC-BE)');
    expect(screen.getByText(/starts MPC-BE at that picture/)).toBeVisible();
    expect(screen.queryByLabelText('Options for playing from a picture')).toBeNull();
    await user.selectOptions(select, 'other');
    await user.type(screen.getByLabelText('Program'), 'C:\\vlc.exe');
    await user.clear(screen.getByLabelText('Options for playing from a picture'));
    await user.type(screen.getByLabelText('Options for playing from a picture'), '{{file}  --x');
    await user.click(screen.getByRole('button', { name: 'Save player' }));
    await waitFor(() =>
      expect(posted('/api/settings')[1]).toEqual({
        player: { path: 'C:\\vlc.exe', startArgs: ['{file}', '--x'] },
      }),
    );
  });

  it('gives typed player options back when another player was only tried', async () => {
    const { user } = open('/settings');
    const select = await screen.findByLabelText('Video player');
    const [known] = state.settings.players;
    await user.click(screen.getByText('Start time options'));
    const options = screen.getByLabelText('Options for playing from a picture');
    await user.clear(options);
    await user.type(options, '{{file} --mine');
    await user.click(screen.getByRole('button', { name: 'Save player' }));
    const mine = { player: { path: known?.path, startArgs: ['{file}', '--mine'] } };
    await waitFor(() => expect(posted('/api/settings')).toEqual([mine]));
    // No start time in it.
    expect(await screen.findByText(/starts at the beginning/)).toBeVisible();
    // Back from "Another program…" changes nothing.
    await user.selectOptions(select, 'other');
    await user.selectOptions(select, known?.path ?? '');
    expect(posted('/api/settings')).toHaveLength(1);
    await user.selectOptions(select, 'default');
    await waitFor(() => expect(posted('/api/settings')).toHaveLength(2));
    await user.selectOptions(select, known?.path ?? '');
    await waitFor(() => expect(posted('/api/settings').at(-1)).toEqual(mine));
  });

  it('takes the place of the videos on this computer where Play streams', async () => {
    state.settings.streams = true;
    const { user } = open('/settings');
    const box = await screen.findByLabelText('E:\\movies on your computer');
    expect(screen.queryByLabelText('Video player')).toBeNull();
    await user.type(box, 'F:\\movies');
    await user.click(screen.getByRole('button', { name: 'Save folders' }));
    await waitFor(() =>
      expect(posted('/api/settings')).toEqual([{ pcFolders: { 'E:\\movies': 'F:\\movies' } }]),
    );
  });

  it('changes the theme, cover size and keys here', async () => {
    const { user } = open('/settings');
    await user.click(await screen.findByRole('radio', { name: 'Light' }));
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
    await user.click(screen.getByRole('radio', { name: 'Large' }));
    expect(usePrefs.getState().density).toBe('l');
    await user.click(screen.getByRole('checkbox', { name: /Show preview pictures/ }));
    expect(usePrefs.getState().hoverPreview).toBe(false);
    await user.click(screen.getByRole('checkbox', { name: /Single-key shortcuts/ }));
    await user.keyboard('b');
    expect(usePrefs.getState().discreet).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Show all shortcuts' }));
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
  });

  it('shows each theme with its own colours, mark and tab icon', async () => {
    const icon = document.createElement('link');
    icon.rel = 'icon';
    document.head.append(icon);
    const { user } = open('/settings');
    const group = within(await screen.findByRole('group', { name: 'Theme' }));
    expect(group.getAllByRole('radio')).toHaveLength(9);
    for (const [name, theme, href] of [
      ['Yotsuba', 'yotsuba', '/icon-yotsuba.svg'],
      ['Yotsuba B', 'yotsuba-b', '/icon-yotsuba-b.svg'],
      ['Futaba', 'futaba', '/icon-futaba.svg'],
      ['Burichan', 'burichan', '/icon-burichan.svg'],
      ['Tomorrow', 'tomorrow', '/icon-tomorrow.svg'],
      ['Photon', 'photon', '/icon-photon.svg'],
      ['Dark', 'dark', '/icon.svg'],
    ] as const) {
      const radio = group.getByRole('radio', { name });
      await user.click(radio);
      expect(radio).toBeChecked();
      expect(document.documentElement).toHaveAttribute('data-theme', theme);
      expect(icon).toHaveAttribute('href', href);
      expect(radio.closest('label')?.querySelector(`[data-theme="${theme}"] svg`)).toHaveAttribute(
        'data-mark',
        theme,
      );
    }
    await user.click(group.getByRole('radio', { name: 'Photon' }));
    await user.click(screen.getByRole('link', { name: 'Library' }));
    const title = await screen.findByRole('heading', { level: 1, name: 'JavVault' });
    expect(title.querySelector('svg')).toHaveAttribute('data-mark', 'photon');
    icon.remove();
  });

  it('is dark when the saved theme is unknown', async () => {
    usePrefs.setState({ theme: 'gone' as never });
    open('/settings');
    await screen.findByText('E:\\movies');
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
  });

  it('has an index that leads to each section', async () => {
    const { user } = open('/settings');
    const index = within(await screen.findByRole('navigation', { name: 'Settings sections' }));
    const link = await index.findByRole('link', { name: 'Player' });
    expect(index.getAllByRole('link').map((l) => l.getAttribute('href'))).toEqual(
      expect.arrayContaining(['/settings#folders', '/settings#headset', '/settings#data']),
    );
    const heading = screen.getByRole('heading', { level: 2, name: 'Player' });
    await user.click(link);
    expect(window.location.hash).toBe('#player');
    await waitFor(() => expect(heading).toHaveFocus());
    // The same link works a second time.
    heading.blur();
    await user.click(link);
    await waitFor(() => expect(heading).toHaveFocus());
  });

  it('opens a library folder in Explorer', async () => {
    const { user } = open('/settings');
    await screen.findByText('E:\\movies');
    await user.click(screen.getAllByRole('button', { name: 'Open' })[0] as HTMLElement);
    await waitFor(() => expect(posted('/open-folder')).toEqual([{ root: 0 }]));
  });
});

it('does not scrub covers when hover previews are off', async () => {
  usePrefs.setState({ hoverPreview: false });
  state.titles = [card(), clip()];
  const { user } = open('/');
  const [first] = await screen.findAllByTestId('cover-card');
  const cover = first?.firstElementChild as HTMLElement;
  await user.hover(cover);
  await act(() => new Promise((r) => setTimeout(r, 450)));
  expect(cover.querySelector('img[src*="/img/frames/"]')).toBeNull();
});
