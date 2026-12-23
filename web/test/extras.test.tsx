import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { App } from '../src/App';
import type { MoveState } from '../src/api/types';
import { ago } from '../src/lib/format';
import { actressStats, foldName, matchesActress } from '../src/lib/people';
import { usePrefs } from '../src/lib/store';
import { calls, card, idleJob, part, state } from './server';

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

/** A third title for Aoi Test, on another shelf. */
const third = () =>
  card({
    id: 'SAVR-300',
    release: '2025-06-01',
    shelf: 'sett/SSS',
    width: 5760,
    size: 3 * 1024 ** 3,
  });

describe('actresses', () => {
  it('lists everyone from the rail, with portraits that discreet mode blurs', async () => {
    state.titles.push(third());
    const { user } = open('/');
    await user.click(await screen.findByRole('link', { name: 'Actresses' }));
    expect(window.location.pathname).toBe('/actresses');
    expect(document.title).toBe('Actresses');
    const cards = await screen.findAllByTestId('actress-card');
    // Most titles first.
    expect(cards.map((c) => c.textContent)).toEqual([
      expect.stringContaining('Aoi Test'),
      expect.stringContaining('Hana Sample'),
    ]);
    expect(cards[0]).toHaveTextContent('2 titles · 2023–2025');
    expect(cards[0]).toHaveAccessibleName(/Aoi Test.*試験葵.*2 titles/);
    for (const img of document.querySelectorAll('main img')) expect(img).toHaveClass('pic');
    expect(screen.getByText('2 · 1 in more than one title')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Actresses' })).toHaveAttribute('aria-current', 'page');
  });

  it('finds by any name, sorts, and opens the only match with Enter', async () => {
    const { user } = open('/actresses');
    const box = await screen.findByRole('textbox', { name: 'Find an actress' });
    await user.type(box, 'hana');
    expect(screen.getAllByTestId('actress-card')).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent('1 of 2');
    await user.clear(box);
    await user.type(box, '試験');
    expect(screen.getByTestId('actress-card')).toHaveTextContent('Aoi Test');
    await user.keyboard('{Enter}');
    expect(window.location.search).toBe('?actress=1');
  });

  it('says when nobody matches', async () => {
    const { user } = open('/actresses?q=zzz');
    expect(await screen.findByText('No actress matches “zzz”')).toBeInTheDocument();
    // The button under the message (the box has its own).
    await user.click(screen.getAllByRole('button', { name: 'Clear search' }).at(-1) as HTMLElement);
    expect(await screen.findAllByTestId('actress-card')).toHaveLength(2);
  });

  it('sorts by name and can hide one-title actresses', async () => {
    state.titles.push(third());
    const { user } = open('/actresses');
    await screen.findAllByTestId('actress-card');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Sort by' }), 'name');
    expect(window.location.search).toContain('sort=name');
    await user.click(screen.getByRole('checkbox', { name: 'Only actresses with 2+ titles' }));
    expect(screen.getAllByTestId('actress-card').map((c) => c.textContent)).toEqual([
      expect.stringContaining('Aoi Test'),
    ]);
    expect(window.location.search).toContain('multi=1');
  });

  it('shows her band above her titles in the library', async () => {
    state.titles.push(third());
    const { user } = open('/?actress=1');
    const band = await screen.findByTestId('actress-band');
    expect(within(band).getByRole('heading', { level: 1, name: 'Aoi Test' })).toBeInTheDocument();
    expect(band).toHaveTextContent('2 titles');
    expect(band).toHaveTextContent('1 in 8K');
    expect(band).toHaveTextContent('2023–2025');
    // The tab title never names her.
    expect(document.title).toBe('Library');
    expect(screen.getByRole('link', { name: 'Actresses' })).toHaveAttribute('aria-current', 'page');
    await user.click(within(band).getByRole('button', { name: /SSS/ }));
    expect(new URLSearchParams(window.location.search).getAll('shelf')).toEqual(['sett/SSS']);
    expect(await screen.findByRole('status')).toHaveTextContent('1 of 4 titles');
    await user.click(within(band).getByRole('link', { name: /All actresses/ }));
    expect(window.location.pathname).toBe('/actresses');
  });

  it('sends /actresses/:id to her titles, and explains an old link', async () => {
    open('/actresses/2');
    expect(await screen.findByTestId('actress-band')).toHaveTextContent('Hana Sample');
    expect(window.location.pathname + window.location.search).toBe('/?actress=2');
  });

  it('explains an actress who is gone', async () => {
    open('/?actress=99');
    expect(
      await screen.findByText(/This actress isn’t in the library any more/),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('actress-band')).not.toBeInTheDocument();
  });
});

describe('the VR switch', () => {
  const pick = (user: ReturnType<typeof userEvent.setup>, name: RegExp) =>
    user.click(screen.getByRole('radio', { name }));
  const cards = () => screen.queryAllByTestId('cover-card').map((c) => c.dataset.id);

  it('applies everywhere, is remembered, and is no filter', async () => {
    const { user } = open('/?q=story');
    await screen.findAllByTestId('cover-card');
    // With both on show, only the title that isn't VR is marked.
    expect(screen.getAllByText('Standard', { selector: '.badge' })).toHaveLength(1);
    expect(screen.getByRole('radio', { name: 'VR, 2 titles' })).not.toBeChecked();
    await pick(user, /^Standard/);
    expect(cards()).toEqual(['ABC-100']);
    expect(screen.getByText('Showing Standard titles, 1 title')).toBeInTheDocument();
    expect(screen.getByText('Standard only')).toBeVisible();
    expect(window.location.search).toBe('?q=story');
    expect(screen.queryByTestId('applied-chip')).toBeNull();
    expect(JSON.parse(localStorage.getItem('jav-vr-prefs') ?? '').state.scope).toBe('nonvr');

    await user.click(screen.getByRole('link', { name: 'Actresses' }));
    expect(await screen.findByText('No actresses in standard titles yet')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Show all' }));
    expect(await screen.findAllByTestId('actress-card')).toHaveLength(2);
  });

  it('says what it keeps out of the results', async () => {
    usePrefs.setState({ scope: 'vr' });
    const { user } = open('/?q=flat');
    expect(await screen.findByText('1 standard title matches.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Show all' }));
    expect(cards()).toEqual(['ABC-100']);
  });

  it('opens an exact ID of the other kind', async () => {
    usePrefs.setState({ scope: 'vr' });
    const { user } = open('/');
    await screen.findAllByTestId('cover-card');
    await user.type(screen.getByLabelText('Search titles'), 'abc100{Enter}');
    expect(await screen.findByTestId('detail')).toHaveAccessibleName('ABC-100');
  });

  it('explains an empty library of one kind', async () => {
    state.titles = state.titles.filter((t) => t.vr);
    usePrefs.setState({ scope: 'nonvr' });
    open('/');
    expect(await screen.findByRole('heading', { name: 'No standard titles yet' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Library folders' })).toHaveAttribute(
      'href',
      '/settings#folders',
    );
  });

  it('can be overruled for one title', async () => {
    const { user } = open('/title/SAVR-271');
    const select = await screen.findByLabelText('Shown as');
    expect(select).toHaveDisplayValue('Automatic: VR');
    expect(screen.getByText('From DMM’s genres')).toBeVisible();
    await user.selectOptions(select, 'nonvr');
    await waitFor(() => expect(posted('/vr')).toEqual([{ choice: 'nonvr' }]));
    expect(await screen.findByText('Shown as Standard')).toBeVisible();
  });
});

describe('previews on a title’s page', () => {
  it('shows every picture, and one button for the full sheet', async () => {
    const { user } = open('/title/SAVR-271');
    await screen.findByRole('heading', { name: 'Preview' });
    expect(screen.getAllByAltText(/frame at/)).toHaveLength(24);
    expect(screen.queryByRole('radio', { name: 'Single' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Open full sheet' }));
    await screen.findByTestId('sheet');
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Part 1' })).toHaveFocus();
  });

  it('says which parts have none', async () => {
    state.files['SAVR-271'] = [part(1), part(2, { frames: [], framesStatus: 'failed' })];
    open('/title/SAVR-271');
    expect(await screen.findByText(/Couldn’t read this video/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Part 2' })).toBeDisabled();
  });
});

describe('duplicates in Review', () => {
  const group = {
    group: 'id:SAVR-271:abc',
    id: 'SAVR-271',
    dvdId: 'SAVR-271',
    title: 'Story SAVR-271',
    copies: [
      { folder: 'sett/GAL/Alice/SAVR-271', part: 'p1', parts: [1], size: 5 * 1024 ** 3 },
      { folder: 'sett/JAV/SAVR-271', part: 'p2', parts: [2, 3], size: 9 * 1024 ** 3 },
    ],
  };

  it('lists both kinds, opens folders, and keeps both with K', async () => {
    const file = { titleId: 'DSVR-101', dvdId: 'DSVR-101', title: 'x', folder: 'a', part: 'q1' };
    state.duplicates = {
      titles: [group],
      sameSize: [
        {
          group: 'size:9:x',
          size: 9 * 1024 ** 3,
          files: [
            { ...file, name: 'one.mp4' },
            { ...file, name: 'two.mp4', part: 'q2' },
          ],
        },
      ],
    };
    const { user } = open('/review?reason=duplicate');
    const list = await screen.findByRole('region', { name: 'Titles to check' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByRole('link', { name: /^Issues 3 to check$/ })).toBeVisible();
    const copies = screen.getByRole('list', { name: 'Copies' });
    expect(copies).toHaveTextContent('parts 2–3 · 9.0 GB');
    await user.click(
      within(copies).getByRole('button', { name: 'Open folder sett\\JAV\\SAVR-271' }),
    );
    await waitFor(() => expect(posted('/reveal')).toEqual([{ part: 'p2' }]));
    expect(screen.getByRole('link', { name: 'Open SAVR-271' })).toHaveAttribute(
      'href',
      '/title/SAVR-271',
    );
    await user.keyboard('k');
    await waitFor(() =>
      expect(posted('/duplicates/keep')).toEqual([{ group: group.group, keep: true }]),
    );
    expect(await screen.findByText(/2 videos of exactly/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(posted('/duplicates/keep')).toHaveLength(2));
  });

  it('is found at its old address too', async () => {
    open('/overview#duplicates');
    await waitFor(() =>
      expect(window.location.pathname + window.location.search).toBe('/review?reason=duplicate'),
    );
  });

  it('is not in the rail or at its old address any more', async () => {
    open('/overview');
    await screen.findAllByTestId('cover-card');
    expect(window.location.pathname).toBe('/');
    expect(screen.queryByRole('link', { name: 'Overview' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Other' })).toBeNull();
  });
});

describe('library folders', () => {
  const form = () => screen.findByRole('form', { name: 'Add a folder' });

  it('adds a folder after a check', async () => {
    const { user } = open('/settings');
    await user.click(await screen.findByRole('button', { name: 'Add a folder' }));
    const add = within(await form());
    const button = add.getByRole('button', { name: 'Add folder' });
    expect(button).toBeDisabled();
    await user.type(add.getByLabelText('Folder'), 'D:\\Flat{Enter}');
    expect(await add.findByTestId('folder-check')).toHaveTextContent(
      '12 videos found, 7 with a JAV ID.',
    );
    // A change needs a new check.
    await user.type(add.getByLabelText('Folder'), 'x');
    expect(button).toBeDisabled();
    await user.click(add.getByRole('button', { name: 'Check' }));
    await add.findByTestId('folder-check');
    await user.click(add.getByRole('radio', { name: 'Standard' }));
    await user.click(add.getByRole('checkbox', { name: 'Only videos with a JAV ID' }));
    await user.click(button);
    await waitFor(() =>
      expect(posted('/folders/add')).toEqual([
        { path: 'D:\\Flatx', type: 'nonvr', onlyIds: true, skip: [], sameDrive: false },
      ]),
    );
    expect(screen.queryByRole('form', { name: 'Add a folder' })).toBeNull();
  });

  it('skips folders inside a folder that is being added', async () => {
    const { user } = open('/settings');
    await user.click(await screen.findByRole('button', { name: 'Add a folder' }));
    const add = within(await form());
    await user.click(add.getByText('Skipped folders: none'));
    const skip = add.getByLabelText('Folder to skip');
    expect(skip).toBeDisabled(); // inside which folder?
    await user.type(add.getByLabelText('Folder'), 'D:\\Flat{Enter}');
    await add.findByTestId('folder-check');
    await user.type(skip, 'nope{Enter}');
    expect(await add.findByText('There is no folder nope in it.')).toBeVisible();
    await user.clear(skip);
    await user.type(skip, 'a\\Clips');
    await user.click(add.getByRole('button', { name: 'Skip this folder' }));
    expect(await add.findByText('Skipped folders: a/Clips')).toBeVisible();
    await user.type(skip, 'b{Enter}');
    await user.click(await add.findByRole('button', { name: 'List the videos in b again' }));
    // Typed, but not added to the list yet.
    await user.type(skip, 'c');
    expect(posted('/folders/check')).toHaveLength(1); // Enter was about the skipped folder
    await user.click(add.getByRole('button', { name: 'Add folder' }));
    await waitFor(() =>
      expect(posted('/folders/add')).toMatchObject([{ path: 'D:\\Flat', skip: ['a/Clips', 'c'] }]),
    );
  });

  it('starts without skipped folders for another folder, and browses inside this one', async () => {
    const { user } = open('/settings');
    await user.click(await screen.findByRole('button', { name: 'Add a folder' }));
    const add = within(await form());
    await user.type(add.getByLabelText('Folder'), 'D:\\Flat{Enter}');
    await add.findByTestId('folder-check');
    await user.click(add.getByText('Skipped folders: none'));
    await user.click(add.getByRole('button', { name: 'Browse for a folder to skip…' }));
    const picker = within(await screen.findByRole('dialog', { name: 'Choose a folder' }));
    await picker.findByText('No folders in here.');
    expect(posted('/folders/list')).toMatchObject([{ path: 'D:\\Flat' }]);
    await user.click(picker.getByRole('button', { name: 'Close' }));
    await user.type(add.getByLabelText('Folder to skip'), 'x{Enter}');
    expect(await add.findByText('Skipped folders: x')).toBeVisible();
    await user.type(add.getByLabelText('Folder'), '2{Enter}');
    await add.findByTestId('folder-check');
    expect(add.getByText('Skipped folders: none')).toBeVisible();
  });

  it('asks for agreement on the data drive, and shows why a folder is refused', async () => {
    state.sameDrive = true;
    const { user } = open('/settings');
    await user.click(await screen.findByRole('button', { name: 'Add a folder' }));
    const add = within(await form());
    await user.type(add.getByLabelText('Folder'), 'C:\\Flat{Enter}');
    const agree = await add.findByRole('checkbox', { name: 'I understand' });
    expect(add.getByRole('button', { name: 'Add folder' })).toBeDisabled();
    await user.click(agree);
    expect(add.getByRole('button', { name: 'Add folder' })).toBeEnabled();
    state.folderError = 'This folder doesn’t exist.';
    await user.click(add.getByRole('button', { name: 'Check' }));
    expect(await add.findByRole('alert')).toHaveTextContent('This folder doesn’t exist.');
    expect(add.getByLabelText('Folder')).toHaveAttribute('aria-invalid', 'true');
  });

  it('asks for agreement when only the program is on that drive', async () => {
    state.appOnDrive = true;
    const { user } = open('/settings');
    await user.click(await screen.findByRole('button', { name: 'Add a folder' }));
    const add = within(await form());
    await user.type(add.getByLabelText('Folder'), 'C:\\Flat{Enter}');
    const agree = await add.findByRole('checkbox', { name: 'I understand' });
    expect(add.getByText(/JavVault itself is on the drive of this folder/)).toBeVisible();
    expect(add.getByRole('button', { name: 'Add folder' })).toBeDisabled();
    await user.click(agree);
    await user.click(add.getByRole('button', { name: 'Add folder' }));
    await waitFor(() => expect(posted('/folders/add')).toMatchObject([{ sameDrive: true }]));
  });

  it('ignores an answer about a path that is no longer there', async () => {
    const { user } = open('/settings');
    await user.click(await screen.findByRole('button', { name: 'Add a folder' }));
    const add = within(await form());
    const box = add.getByLabelText('Folder');
    await user.type(box, 'D:\\A{Enter}B');
    await waitFor(() => expect(posted('/folders/check')).toHaveLength(1));
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(add.queryByTestId('folder-check')).toBeNull();
    expect(add.getByRole('button', { name: 'Add folder' })).toBeDisabled();
  });

  it('browses for a folder', async () => {
    const { user } = open('/settings');
    await user.click(await screen.findByRole('button', { name: 'Add a folder' }));
    await user.click(within(await form()).getByRole('button', { name: 'Browse…' }));
    const picker = within(await screen.findByRole('dialog', { name: 'Choose a folder' }));
    expect(picker.getByRole('button', { name: 'Use this folder' })).toBeDisabled();
    await user.click(await picker.findByRole('button', { name: 'D:' }));
    expect(await picker.findByText('No folders in here.')).toBeVisible();
    await user.click(picker.getByRole('button', { name: 'Use this folder' }));
    expect(within(await form()).getByLabelText('Folder')).toHaveValue('D:\\');
    await waitFor(() => expect(posted('/folders/check')).toEqual([{ path: 'D:\\' }]));
  });

  it('changes the type and the skipped folders', async () => {
    const { user } = open('/settings');
    const row = within(await screen.findByTestId('folder-row'));
    expect(row.getByRole('button', { name: 'Remove E:\\movies…' })).toBeDisabled(); // the only one
    await user.selectOptions(row.getByLabelText('What’s in it'), 'vr');
    await waitFor(() =>
      expect(posted('/folders/change')).toEqual([{ path: 'E:\\movies', type: 'vr' }]),
    );
    await user.click(row.getByText('Skipped folders: non'));
    await user.type(row.getByLabelText('Folder to skip'), 'sett\\X{Enter}');
    await waitFor(() =>
      expect(posted('/folders/change')[1]).toEqual({
        path: 'E:\\movies',
        skip: ['non', 'sett\\X'],
      }),
    );
    await user.click(row.getByRole('checkbox', { name: 'Only videos with a JAV ID' }));
    await waitFor(() =>
      expect(posted('/folders/change')[2]).toEqual({ path: 'E:\\movies', onlyIds: true }),
    );
  });

  it('removes a folder after asking', async () => {
    state.settings.folders.push({
      path: 'D:\\Flat',
      type: 'nonvr',
      skip: [],
      onlyIds: false,
      addSubtitles: false,
      noEnglish: 0,
      available: false,
      videos: 3,
      titles: 2,
    });
    const { user } = open('/settings');
    await user.click(await screen.findByRole('button', { name: 'Remove D:\\Flat…' }));
    const dialog = within(screen.getByRole('dialog', { name: /Remove this folder/ }));
    expect(dialog.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    expect(dialog.getByText(/Nothing in the folder is changed/)).toBeVisible();
    await user.click(dialog.getByRole('button', { name: 'Remove from JavVault' }));
    await waitFor(() => expect(posted('/folders/remove')).toEqual([{ path: 'D:\\Flat' }]));
    await waitFor(() => expect(screen.getAllByTestId('folder-row')).toHaveLength(1));
  });

  it('is locked while an update runs', async () => {
    state.job = { ...idleJob, running: 'sync', step: 'Scanning library' };
    open('/settings');
    expect(await screen.findByText(/Changing a folder here starts it again/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Add a folder' })).toBeDisabled();
    // A wrong choice can be corrected at once.
    const row = within(screen.getByTestId('folder-row'));
    expect(row.getByRole('checkbox', { name: 'Only videos with a JAV ID' })).toBeEnabled();
    expect(row.getByLabelText('What’s in it')).toBeEnabled();
  });

  it('shows what is not listed, and lets it get an ID', async () => {
    const { user } = open('/settings');
    await user.click(await screen.findByText('1 video not listed'));
    await user.click(await screen.findByRole('button', { name: 'Give holiday clip.mp4 an ID…' }));
    expect(await screen.findByRole('dialog', { name: 'Fix ID' })).toBeVisible();
  });
});

describe('moving the data folder', () => {
  it('checks, moves, and says how it went', async () => {
    const { user } = open('/settings');
    await user.click(await screen.findByRole('button', { name: 'Move…' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Move JavVault’s data' }));
    const go = dialog.getByRole('button', { name: 'Move data' });
    expect(go).toBeDisabled();
    await user.type(dialog.getByLabelText('New folder'), 'D:\\data{Enter}');
    expect(await dialog.findByTestId('move-check')).toHaveTextContent('1.0 GB in 1,200 files');
    expect(dialog.getByText('Then the old folder is deleted.')).toBeVisible();
    await user.click(go);
    const bar = await screen.findByRole('progressbar', { name: 'Copying' });
    expect(bar).toHaveAttribute('aria-valuenow', '25');
    state.move = { ...(state.move as MoveState), state: 'done', left: [] };
    expect(
      await screen.findByText(/The old folder is deleted\./, undefined, { timeout: 3000 }),
    ).toBeVisible();
    expect(screen.queryByRole('progressbar', { name: 'Copying' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Move…' })).toHaveFocus();
  });

  it('says when it failed, and what was left behind', async () => {
    const move: MoveState = {
      state: 'failed',
      from: 'C:\\data',
      to: 'D:\\data',
      step: 'check',
      done: 1,
      total: 1,
      error: '1 file didn’t match.',
      left: [],
    };
    state.move = move;
    const { client } = open('/settings');
    expect(await screen.findByText(/The data wasn’t moved: 1 file didn’t match/)).toBeVisible();
    state.move = { ...move, state: 'done', error: null, left: ['old.log'] };
    await client.invalidateQueries({ queryKey: ['move'] });
    expect(await screen.findByText('old.log')).toBeVisible();
  });
});

describe('headset settings', () => {
  it('is off until turned on, then shows the address and the PIN', async () => {
    const { user } = open('/settings');
    const box = await screen.findByRole('checkbox', { name: /Quest headset/ });
    expect(box).not.toBeChecked();
    expect(screen.getByText('Off. Other devices can’t reach JavVault.')).toBeInTheDocument();
    await user.click(box);
    expect(posted('/api/headset')).toEqual([{ enabled: true }]);
    expect(await screen.findByTestId('headset-address-heresphere')).toHaveTextContent(
      /^http:\/\/192\.168\.1\.20:8738\/heresphere$/,
    );
    expect(screen.getByTestId('headset-address-deovr')).toHaveTextContent(
      /^http:\/\/192\.168\.1\.20:8738$/,
    );
    expect(screen.getByRole('img', { name: 'PIN 4 8 1 9 0 3' })).toBeInTheDocument();
    expect(screen.getByTestId('headset-status')).toHaveTextContent('Waiting for the headset');
    expect(screen.getByText('Other addresses')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'New PIN' }));
    expect(await screen.findByRole('img', { name: 'PIN 1 3 5 7 9 0' })).toBeInTheDocument();
    expect(
      screen.getByText('New PIN made. Every device will ask for it again.'),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Copy the HereSphere address' }));
    expect(await navigator.clipboard.readText()).toBe('http://192.168.1.20:8738/heresphere');
    expect(await screen.findByText('Copied the HereSphere address')).toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: /Quest headset/ }));
    expect(await screen.findByText('Off. Other devices can’t reach JavVault.')).toBeInTheDocument();
  });

  it('lets the user make a list of folders, also of actresses', async () => {
    state.headset = { ...state.headset, enabled: true, running: true };
    const { user } = open('/settings');
    const box = within(await screen.findByTestId('headset-folders'));
    const last = () => (posted('/headset/folders').at(-1) as { folders: unknown }).folders;
    expect(box.getByRole('radio', { name: 'Automatic (103)' })).toBeChecked();
    await user.click(box.getByRole('radio', { name: 'My own list' }));
    await waitFor(() => expect(last()).toEqual(['recent', 'all', 'genre:Drama']));

    await user.click(box.getByRole('radio', { name: 'Actresses' }));
    await user.type(box.getByRole('searchbox', { name: 'Find actresses' }), '試験');
    const aoi = box.getByRole('button', { name: /^Aoi Test/ });
    await user.click(aoi);
    expect(aoi).toHaveAttribute('aria-pressed', 'true');
    // The focus follows the folder.
    await user.click(box.getByRole('button', { name: 'Move Aoi Test up' }));
    await waitFor(() => expect(last()).toEqual(['recent', 'all', 'actress:1', 'genre:Drama']));
    await waitFor(() =>
      expect(box.getByRole('button', { name: 'Move Aoi Test up' })).toHaveFocus(),
    );
    expect(box.getByText('Aoi Test, now number 3 of 4')).toBeInTheDocument();
    await user.click(box.getByRole('button', { name: 'Remove All titles' }));
    await user.click(box.getByRole('radio', { name: 'Shelves' }));
    await user.click(box.getByRole('button', { name: 'Add all 2 shelves' }));
    await waitFor(() =>
      expect(last()).toEqual([
        'recent',
        'actress:1',
        'genre:Drama',
        'shelf:sett/GAL',
        'shelf:sett/JAV',
      ]),
    );
    await user.click(box.getByRole('radio', { name: 'Automatic (103)' }));
    await waitFor(() => expect(last()).toBeNull());
  });

  it('says when and from where the headset connected', async () => {
    state.headset = {
      ...state.headset,
      enabled: true,
      running: true,
      lastSeen: { at: Date.now() - 120_000, ip: '::ffff:192.168.1.31', app: 'HereSphere' },
    };
    open('/settings#headset');
    expect(await screen.findByTestId('headset-status')).toHaveTextContent(
      'Headset connected 2 minutes ago from 192.168.1.31',
    );
  });

  it('offers Try again when the port is busy', async () => {
    state.headset = {
      ...state.headset,
      enabled: true,
      error: 'Port 8738 is already used by another program.',
    };
    const { user } = open('/settings');
    expect(await screen.findByTestId('headset-status')).toHaveTextContent(
      'Couldn’t start: another program is using port 8738.',
    );
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(posted('/api/headset')).toEqual([{ enabled: true, phones: false }]);
  });

  it('says when sign-in is paused after many wrong PINs', async () => {
    state.headset = { ...state.headset, enabled: true, lockedUntil: Date.now() + 600_000 };
    open('/settings');
    expect(await screen.findByTestId('headset-status')).toHaveTextContent(
      /Too many wrong PINs, so nobody can sign in until/,
    );
  });

  it('warns about wrong PINs', async () => {
    state.headset = {
      ...state.headset,
      enabled: true,
      wrongPin: { at: Date.now() - 60_000, ip: '192.168.1.44', count: 3 },
    };
    open('/settings');
    expect(await screen.findByTestId('headset-status')).toHaveTextContent(
      'Someone typed a wrong PIN 3 times from 192.168.1.44, 1 minute ago.',
    );
  });

  it('has its own item in the rail while on, with the address and the PIN', async () => {
    state.headset = { ...state.headset, enabled: true, running: true };
    const { user } = open('/');
    await user.click(await screen.findByRole('button', { name: 'Headset' }));
    expect(screen.getByText('http://192.168.1.20:8738')).toBeVisible();
    expect(screen.getByText('http://192.168.1.20:8738/heresphere')).toBeVisible();
    expect(screen.getByRole('img', { name: 'PIN 4 8 1 9 0 3' })).toHaveTextContent('481903');
    await user.click(screen.getByRole('link', { name: /Headset settings/ }));
    expect(window.location.pathname + window.location.hash).toBe('/settings#headset');
    expect(screen.queryByText('Headset access is on')).toBeNull();
    // Also when that page is already open.
    await user.click(screen.getByRole('button', { name: 'Headset' }));
    await user.click(screen.getByRole('link', { name: /Headset settings/ }));
    expect(screen.queryByText('Headset access is on')).toBeNull();
  });

  it('is not in the rail while off', async () => {
    open('/');
    await screen.findAllByTestId('cover-card');
    expect(screen.queryByRole('button', { name: 'Headset' })).toBeNull();
  });
});

describe('helpers', () => {
  it('fold names so spelling differences still match', () => {
    expect(foldName('Yūri Ōtsuka')).toBe(foldName('yuri ootsuka'));
    expect(foldName('Shouko')).toBe('shoko');
    expect(matchesActress({ name: 'Aoi Test', ja: '試験葵' }, 'aoi te')).toBe(true);
    expect(matchesActress({ name: 'Aoi Test', ja: null }, 'hana')).toBe(false);
  });

  it('works out actress figures', () => {
    const titles = [...state.titles, third()];
    const [aoi] = actressStats(titles).sort((a, b) => b.titles - a.titles);
    expect(aoi).toMatchObject({ id: '1', titles: 2, eightK: 1, first: '2023', last: '2025' });
    expect(aoi?.shelves.map((s) => s.value)).toEqual(['sett/GAL/Alice', 'sett/SSS']);
    expect(ago(Date.now() - 10_000)).toBe('just now');
    expect(ago(Date.now() - 3 * 3600_000)).toBe('3 hours ago');
  });
});

describe('phones and tablets, on the PC', () => {
  it('shows a code to point the camera at once they are switched on', async () => {
    const { user } = open('/settings#headset');
    await user.click(await screen.findByRole('checkbox', { name: /Phones and tablets/ }));
    expect(posted('/api/headset')).toEqual([{ phones: true }]);
    expect(await screen.findByTestId('phone-address')).toHaveTextContent(
      'http://192.168.1.20:8738',
    );
    expect(await screen.findByTestId('remote-qr')).toBeInTheDocument();
    expect(screen.getByText('Other addresses')).toBeInTheDocument();
    // The headset's own addresses only show with its own switch.
    expect(screen.queryByTestId('headset-address-heresphere')).toBeNull();
    await user.click(await screen.findByRole('button', { name: 'Devices' }));
    expect(await screen.findByText('Other devices can connect')).toBeInTheDocument();
  });
});
