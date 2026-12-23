import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, HttpResponse, http } from 'msw';
import { BrowserRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import type { MoveState } from '../src/api/types';
import { folderAbove } from '../src/lib/format';
import { useEta } from '../src/lib/hooks';
import { useToasts } from '../src/lib/store';
import { screenSize } from './screen';
import { calls, idleJob, reviewItem, server, state, subtitleList } from './server';

/** Things that went wrong once: each test fails without its fix. */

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
const broken = () => HttpResponse.json({ error: 'It broke' }, { status: 500 });

describe('issues', () => {
  const items = () => [
    reviewItem({ id: 'PXVR-248', dvdId: 'PXVR-248', reason: 'no-id', file: 'x.mp4' }),
    reviewItem(),
  ];

  it.each([true, false])('shows the rest after the last of a kind (wide: %s)', async (wide) => {
    screenSize.wide = wide;
    state.review = items();
    const { user, client } = open('/review');
    const list = await screen.findByRole('region', { name: 'Titles to check' });
    const kinds = within(list).getByRole('group', { name: 'Show' });
    await user.click(within(kinds).getAllByRole('button')[1] as HTMLElement);
    const left = () =>
      within(screen.getByRole('region', { name: 'Titles to check' })).getAllByRole('listitem');
    expect(left()).toHaveLength(1);
    const shown = left()[0]?.querySelector('button')?.dataset.id;
    state.review = state.review.filter((r) => r.id !== shown);
    await act(() => client.invalidateQueries({ queryKey: ['review'] }));
    await waitFor(() =>
      expect(left()[0]?.querySelector('button')?.dataset.id).toBe(state.review[0]?.id),
    );
    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('starts with typing an ID when there is none to pick', async () => {
    state.review = [reviewItem({ id: 'o-abc', kind: 'other', dvdId: null, candidates: [] })];
    const { user } = open('/review');
    const field = await screen.findByRole('textbox', { name: 'ID' });
    // Nothing typed yet: it says what it wants.
    await user.keyboard('{Enter}');
    expect(screen.getByRole('alert')).toHaveTextContent('doesn’t look like an ID');
    await user.clear(field);
    await user.type(field, 'vrkm-1270{Enter}');
    expect(await screen.findByText('Found VRKM-1270')).toBeVisible();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(posted('/identity')).toEqual([{ dvdId: 'VRKM-1270' }]));
  });

  it('can look an ID up again after an error', async () => {
    server.use(http.post('*/lookup', broken, { once: true }));
    const { user } = open('/review');
    await user.click(await screen.findByRole('button', { name: 'Look it up again' }));
    expect(await screen.findByText('Found DSVR-101')).toBeVisible();
  });
});

describe('library folders', () => {
  it('waits for the new list before the next skipped folder', async () => {
    server.use(
      http.post('*/api/folders/change', async ({ request }) => {
        const body = (await request.json()) as { path: string; skip: string[] };
        calls.push({ url: '/api/folders/change', body });
        state.settings.folders = state.settings.folders.map((f) => ({ ...f, ...body }));
        return HttpResponse.json(state.settings);
      }),
    );
    const { user } = open('/settings');
    const row = within(await screen.findByTestId('folder-row'));
    await user.click(row.getByText('Skipped folders: non'));
    // From here on the new settings take a while.
    server.use(
      http.get('*/api/settings', async () => {
        await delay(150);
        return HttpResponse.json(state.settings);
      }),
    );
    const field = row.getByLabelText('Folder to skip');
    await user.type(field, 'one{Enter}');
    await waitFor(() => expect(posted('/folders/change')).toHaveLength(1));
    // Typing goes on meanwhile, but it is not sent yet.
    await waitFor(() => expect(field).toHaveValue(''));
    await user.type(field, 'two{Enter}');
    expect(posted('/folders/change')).toHaveLength(1);
    const skip = row.getByRole('button', { name: 'Skip this folder' });
    await waitFor(() => expect(skip).toBeEnabled());
    await user.click(skip);
    await waitFor(() => expect(posted('/folders/change')).toHaveLength(2));
    expect(posted('/folders/change')[1]).toMatchObject({ skip: ['non', 'one', 'two'] });
  });

  it('goes up from a folder that can’t be opened', async () => {
    const asked: (string | null)[] = [];
    server.use(
      http.post('*/api/folders/list', async ({ request }) => {
        const { path } = (await request.json()) as { path: string | null };
        asked.push(path);
        if (path === 'D:\\a\\b') return broken();
        if (path === null) await delay(100);
        const folder = path === 'D:\\a' ? { name: 'b', path: 'D:\\a\\b' } : null;
        return HttpResponse.json({
          path,
          parent: path === 'D:\\a' ? 'D:\\' : null,
          folders: folder ? [folder] : [{ name: 'a', path: 'D:\\a' }],
        });
      }),
    );
    const { user } = open('/settings');
    await user.click(await screen.findByRole('button', { name: 'Add a folder' }));
    await user.click(await screen.findByRole('button', { name: 'Browse…' }));
    const picker = within(await screen.findByRole('dialog', { name: 'Choose a folder' }));
    const up = picker.getByRole('button', { name: 'Up one level' });
    await user.click(await picker.findByRole('button', { name: 'a' }));
    await user.click(await picker.findByRole('button', { name: 'b' }));
    expect(await picker.findByText('It broke')).toBeVisible();
    await user.click(up);
    expect(await picker.findByRole('button', { name: 'b' })).toBeVisible();
    expect(asked.at(-1)).toBe('D:\\a');
  });

  it('can’t go up while a folder is loading', async () => {
    server.use(
      http.post('*/api/folders/list', async ({ request }) => {
        const { path } = (await request.json()) as { path: string | null };
        if (path) await delay('infinite');
        return HttpResponse.json({ path, parent: null, folders: [{ name: 'D:', path: 'D:\\' }] });
      }),
    );
    const { user } = open('/settings');
    await user.click(await screen.findByRole('button', { name: 'Add a folder' }));
    await user.click(await screen.findByRole('button', { name: 'Browse…' }));
    const picker = within(await screen.findByRole('dialog', { name: 'Choose a folder' }));
    await user.click(await picker.findByRole('button', { name: 'D:' }));
    expect(picker.getByText('Loading…')).toBeVisible();
    expect(picker.getByRole('button', { name: 'Up one level' })).toBeDisabled();
  });

  it('knows the folder above', () => {
    expect(folderAbove('D:\\a\\b\\')).toBe('D:\\a');
    expect(folderAbove('D:\\a')).toBe('D:\\');
    expect(folderAbove('D:\\')).toBeNull();
    expect(folderAbove('\\\\nas\\videos\\new')).toBe('\\\\nas\\videos');
    expect(folderAbove('\\\\nas\\videos')).toBeNull();
    expect(folderAbove('/mnt/x')).toBe('/mnt');
    expect(folderAbove('/mnt')).toBe('/');
  });
});

it('keeps the dialog open while the data is moved', async () => {
  state.move = {
    state: 'running',
    from: 'C:\\data',
    to: 'D:\\data',
    step: 'copy',
    done: 1,
    total: 4,
    error: null,
    left: [],
  } satisfies MoveState;
  open('/settings');
  const dialog = await screen.findByRole<HTMLDialogElement>('dialog', { name: /^Moving/ });
  // What a browser does with the second Escape in a row, whatever the page says.
  act(() => dialog.close());
  expect(dialog.open).toBe(true);
});

describe('folders in the headset', () => {
  const own = ['all', 'actress:1'];
  const start = async () => {
    state.headset = { ...state.headset, enabled: true, running: true };
    state.headsetFolders.chosen = own;
    const r = open('/settings');
    const box = within(await screen.findByTestId('headset-folders'));
    const last = () => (posted('/headset/folders').at(-1) as { folders: unknown }).folders;
    const automatic = () => box.getByRole('radio', { name: 'Automatic (103)' });
    await r.user.click(automatic());
    await waitFor(() => expect(last()).toBeNull());
    return { ...r, box, last, automatic };
  };

  it('gives the own list back after Automatic', async () => {
    const { user, box, last } = await start();
    await user.click(box.getByRole('radio', { name: 'My own list' }));
    await waitFor(() => expect(last()).toEqual(own));
  });

  it('can undo it', async () => {
    const { user, box, last } = await start();
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(last()).toEqual(own));
    expect(box.getByRole('radio', { name: 'My own list' })).toBeChecked();
  });

  it('isn’t put back by an answer from before the change', async () => {
    const { user, client, box, automatic } = await start();
    let asked = false;
    let give = () => {};
    const answer = new Promise<void>((r) => {
      give = r;
    });
    server.use(
      http.get('*/api/headset/folders', async () => {
        asked = true;
        await answer;
        return HttpResponse.json({ ...state.headsetFolders, chosen: null });
      }),
    );
    void client.invalidateQueries({ queryKey: ['headset-folders'] });
    await waitFor(() => expect(asked).toBe(true));
    await user.click(box.getByRole('radio', { name: 'My own list' }));
    give();
    await act(() => new Promise((r) => setTimeout(r, 100)));
    expect(automatic()).not.toBeChecked();
  });
});

describe('what couldn’t be loaded', () => {
  it('says so on the Queue page, and tries again', async () => {
    server.use(http.get('*/api/queue', broken, { once: true }));
    const { user } = open('/queue');
    expect(await screen.findByRole('alert')).toHaveTextContent('It broke');
    expect(screen.queryByText('Loading…')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('progressbar', { name: 'Details' })).toBeVisible();
  });

  it('says so for the subtitles that are being made', async () => {
    state.subtitles = subtitleList();
    server.use(http.get('*/api/subtitles', broken, { once: true }));
    const { user } = open('/queue');
    const error = await screen.findByText('It broke');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(error).not.toBeInTheDocument());
  });

  it('says so for the programs that make them', async () => {
    state.subtitles = subtitleList();
    server.use(http.get('*/api/subtitles/programs', broken, { once: true }));
    const { user } = open('/settings');
    expect(await screen.findByText('It broke')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/WhisperJAV: found/)).toBeVisible();
  });
});

it('doesn’t take a double click for a yes to removing titles', async () => {
  state.job = { ...idleJob, refused: '40 of 60 titles are missing' };
  const { user } = open('/');
  await screen.findAllByTestId('cover-card');
  await user.click(screen.getByRole('button', { name: 'Update' }));
  await user.dblClick(screen.getByRole('button', { name: 'Remove the missing titles' }));
  const yes = screen.getByRole('button', { name: 'Yes, they really are gone' });
  expect(posted('/sync')).toEqual([]);
  await user.click(yes);
  await waitFor(() => expect(posted('/sync')).toHaveLength(1));
});

it('leaves the focus alone in the library after Back led to another page', async () => {
  const { user } = open('/queue');
  await screen.findByRole('progressbar', { name: 'Details' });
  act(() => {
    window.history.pushState(null, '', '/title/SAVR-271');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await screen.findByTestId('detail');
  act(() => window.history.back());
  await screen.findByRole('progressbar', { name: 'Details' });
  const link = screen.getByRole('link', { name: /^Library/ });
  await user.click(link);
  await screen.findAllByTestId('cover-card');
  await act(() => new Promise((r) => setTimeout(r, 50)));
  expect(document.activeElement).not.toHaveAttribute('data-id', 'SAVR-271');
});

it('keeps a message while its button has the focus, also when the mouse leaves', () => {
  vi.useFakeTimers();
  try {
    open('/');
    act(() => useToasts.getState().show('Done', false, { label: 'Undo', run: () => {} }));
    const undo = screen.getByRole('button', { name: 'Undo' });
    const toast = undo.closest('li') as HTMLElement;
    act(() => undo.focus());
    fireEvent.pointerEnter(toast);
    fireEvent.pointerLeave(toast);
    act(() => vi.advanceTimersByTime(11_000));
    expect(undo).toBeInTheDocument();
    act(() => undo.blur());
    act(() => vi.advanceTimersByTime(11_000));
    expect(undo).not.toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

it('leaves a pause out of the time that is left', () => {
  vi.useFakeTimers();
  try {
    const { result, rerender } = renderHook((p) => useEta(p.done, 100, p.running), {
      initialProps: { done: 0, running: true },
    });
    const later = (ms: number, done: number, running = true) => {
      vi.advanceTimersByTime(ms);
      rerender({ done, running });
    };
    later(60_000, 10);
    expect(result.current).toBe('about 9 min left');
    later(0, 10, false);
    expect(result.current).toBeNull();
    later(3_600_000, 10);
    expect(result.current).toBeNull();
    later(60_000, 20);
    expect(result.current).toBe('about 8 min left');
  } finally {
    vi.useRealTimers();
  }
});
