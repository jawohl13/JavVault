import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { estimate } from '../src/lib/format';
import { canTick, noTick, rangeIds, selectionSums } from '../src/lib/library';
import { NOT_SELECTING, usePrefs, useSelection } from '../src/lib/store';
import { calls, card, part, queuedVideo, server, state, subtitleList } from './server';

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
const cards = () => screen.queryAllByTestId('cover-card').map((c) => c.dataset.id);
const cover = (id: string) =>
  screen.getAllByTestId('cover-card').find((c) => c.dataset.id === id) as HTMLElement;
const ticked = () =>
  screen
    .queryAllByTestId('cover-card')
    .filter((c) => c.getAttribute('aria-checked') === 'true')
    .map((c) => c.dataset.id);
const posted = (end: string) => calls.filter((c) => c.url.endsWith(end)).map((c) => c.body);
const bar = () => within(screen.getByTestId('select-bar'));

/** Without English subtitles; newest first. */
const needy = (n: number, over: Parameters<typeof card>[0] = {}) =>
  card({
    id: `ABC-${100 + n}`,
    release: `2024-01-${String(30 - n).padStart(2, '0')}`,
    noEnglish: 1,
    noEnglishSeconds: 3600,
    ...over,
  });

beforeEach(() => {
  useSelection.setState(NOT_SELECTING);
  state.subtitles = subtitleList();
  state.titles = [
    needy(1),
    needy(2, { parts: 4, noEnglish: 2, noEnglishSeconds: 7200 }),
    needy(3, { subs: 'waiting' }),
    needy(4),
    needy(5, { subsAllowed: false }),
    needy(6, { vr: false }),
    card({ id: 'ENG-1', release: '2020-01-01' }),
  ];
});

/** The library with the covers as tick boxes. */
async function choosing(url = '/') {
  const r = open(url);
  await r.user.click(await screen.findByRole('button', { name: 'Make subtitles…' }));
  await screen.findByTestId('select-bar');
  return r;
}

describe('what can be ticked', () => {
  it('gives the reason when it can’t', () => {
    const reasons = state.titles.map(noTick);
    expect(reasons).toEqual([null, null, 'In the queue', null, 'Folder not allowed', null, null]);
  });

  it('finds ranges both ways, without what can’t be ticked', () => {
    const ids = ['ABC-101', 'ABC-102', 'ABC-104'];
    expect(rangeIds(state.titles, 'ABC-101', 'ABC-105')).toEqual(ids);
    expect(rangeIds(state.titles, 'ABC-105', 'ABC-101')).toEqual(ids);
    expect(rangeIds(state.titles, 'gone', 'ABC-102')).toEqual(['ABC-102']);
    expect(rangeIds(state.titles, 'ABC-101', 'gone')).toEqual([]);
  });

  it('adds up only what will be made', () => {
    const sums = selectionSums(state.titles, new Set(['ABC-102', 'ABC-103', 'ENG-1', 'gone']));
    expect(sums).toMatchObject({ videos: 3, seconds: 7200 + 3600, kept: 2, again: 1 });
    expect(sums.ticked.every(canTick)).toBe(true);
  });

  it('is not more exact than it can be', () => {
    expect([30, 400, 6500, 50_000].map(estimate)).toEqual([
      '1 min',
      '7 min',
      '1 h 50 m',
      '14 hours',
    ]);
  });
});

describe('choosing titles', () => {
  it('is only there when it is turned on', async () => {
    state.subtitles = subtitleList([], { enabled: false });
    const { user } = open();
    await screen.findAllByTestId('cover-card');
    expect(screen.queryByRole('button', { name: 'Make subtitles…' })).toBeNull();
    await user.keyboard('x');
    expect(screen.queryByTestId('select-bar')).toBeNull();
  });

  it('leaves the filters as they are', async () => {
    const { user } = await choosing('/?subs=yes');
    expect(cards()).toContain('ENG-1');
    expect(window.location.search).toBe('?subs=yes');
    await user.click(bar().getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('select-bar')).toBeNull();
    expect(window.location.search).toBe('?subs=yes');
    expect(screen.getByRole('button', { name: 'Make subtitles…' })).toHaveFocus();
  });

  it('gives no time before this PC’s speed is known', async () => {
    if (state.subtitles) state.subtitles.speed = null;
    const { user } = await choosing();
    await user.click(cover('ABC-101'));
    expect(bar().getByText('How long it takes is known after the first video.')).toBeVisible();
    expect(bar().queryByText(/Takes about/)).toBeNull();
  });

  it('ticks with a click, a range with Shift, and queues them', async () => {
    const { user } = await choosing();
    await user.click(cover('ABC-101'));
    expect(screen.queryByTestId('detail')).toBeNull();
    expect(cover('ABC-101')).toHaveAttribute('role', 'checkbox');
    await user.keyboard('{Shift>}');
    await user.click(cover('ABC-104'));
    await user.keyboard('{/Shift}');
    expect(ticked()).toEqual(['ABC-101', 'ABC-102', 'ABC-104']);
    expect(bar().getByText('3 titles')).toBeVisible();
    expect(bar().getByText('2 videos have English already.')).toBeVisible();
    expect(bar().getByText('Takes about 25 min.')).toBeVisible();
    await user.click(bar().getByRole('button', { name: 'Make 4 subtitles' }));
    await waitFor(() =>
      expect(posted('/subtitles/add')).toEqual([
        { titles: ['ABC-101', 'ABC-102', 'ABC-104'], first: false },
      ]),
    );
    expect(await screen.findByText('4 videos added to the queue.')).toBeVisible();
    expect(screen.queryByTestId('select-bar')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Show queue' }));
    expect(await screen.findByRole('heading', { name: 'English subtitles' })).toBeVisible();
  });

  it('takes a title that has English, and says that it is replaced', async () => {
    const { user } = await choosing();
    await user.click(cover('ENG-1'));
    expect(ticked()).toEqual(['ENG-1']);
    expect(bar().getByText(/^Replaces the English subtitles of 1 video\./)).toBeVisible();
    await user.click(bar().getByRole('button', { name: 'Make 1 subtitle' }));
    await waitFor(() =>
      expect(posted('/subtitles/add')).toEqual([{ titles: ['ENG-1'], first: true }]),
    );
  });

  it('leaves titles alone that can’t be ticked, and says why', async () => {
    const { user } = await choosing();
    await user.click(cover('ABC-103'));
    await user.click(cover('ABC-105'));
    expect(ticked()).toEqual([]);
    expect(cover('ABC-103')).toHaveAccessibleName(/^In the queue ABC-103/);
    expect(cover('ABC-105')).toHaveAttribute('aria-disabled', 'true');
    expect(cover('ABC-105')).toHaveAccessibleName(/^Folder not allowed/);
    expect(cover('ABC-102')).toHaveAccessibleName(/2 of 4 videos need English subtitles/);
    expect(bar().getByRole('button', { name: 'Make subtitles' })).toBeDisabled();
    expect(bar().getByText(/1 title is in a folder where/)).toBeVisible();
  });

  it('works with the keyboard: X, Space, Enter, Ctrl+A and Escape', async () => {
    usePrefs.setState({ discreet: true });
    const { user } = open();
    await screen.findAllByTestId('cover-card');
    cover('ABC-101').focus();
    await user.keyboard('x');
    expect(cover('ABC-101')).toHaveFocus();
    await user.keyboard(' ');
    expect(ticked()).toEqual(['ABC-101']);
    await user.keyboard('{ArrowRight}');
    expect(ticked()).toEqual(['ABC-101']);
    await user.keyboard('{Shift>} {/Shift}');
    expect(ticked()).toEqual(['ABC-101', 'ABC-102']);
    await user.keyboard('{Control>}a{/Control}');
    expect(ticked()).toEqual(['ABC-101', 'ABC-102', 'ABC-104', 'ABC-106', 'ENG-1']);
    await user.keyboard('{Enter}');
    expect(await screen.findByTestId('detail')).toHaveAccessibleName('ABC-102');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('detail')).toBeNull());
    expect(ticked()).toHaveLength(5);
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('select-bar')).toBeNull();
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(ticked()).toHaveLength(5);
  });

  it('keeps ticks through a search and the VR switch, and shows them all', async () => {
    const { user } = await choosing();
    await user.click(cover('ABC-101'));
    await user.click(cover('ABC-106'));
    await user.click(screen.getByRole('radio', { name: /^Standard/ }));
    expect(cards()).toEqual(['ABC-106']);
    expect(bar().getByText('2 titles')).toBeVisible();
    expect(bar().getByText(/1 of them isn’t shown/)).toBeVisible();
    await user.click(bar().getByRole('button', { name: 'Show all 2 ticked' }));
    expect(cards()).toEqual(['ABC-101', 'ABC-106']);
    await user.click(cover('ABC-101'));
    expect(cards()).toEqual(['ABC-101', 'ABC-106']);
    await user.click(screen.getByRole('button', { name: 'Remove filter Ticked titles' }));
    expect(cards()).toEqual(['ABC-106']);
  });

  it('Select all ticks what is shown and leaves the rest alone', async () => {
    const { user } = await choosing();
    await user.click(cover('ABC-106'));
    await user.click(screen.getByRole('radio', { name: /^VR/ }));
    const all = bar().getByRole<HTMLInputElement>('checkbox', { name: 'Select all 4' });
    await user.click(all);
    expect(all).toBeChecked();
    expect(bar().getByText('5 titles')).toBeVisible();
    await user.click(cover('ABC-101'));
    expect(all.indeterminate).toBe(true);
    await user.click(all);
    await user.click(all);
    expect(ticked()).toEqual([]);
    expect(bar().getByText('1 title')).toBeVisible();
  });

  it('opens a title from its button without unticking anything', async () => {
    const { user } = await choosing();
    await user.click(cover('ABC-101'));
    await user.click(screen.getByRole('button', { name: 'Open ABC-104' }));
    expect(await screen.findByTestId('detail')).toHaveAccessibleName('ABC-104');
    expect([...useSelection.getState().ids]).toEqual(['ABC-101']);
  });

  it('says what they will wait for', async () => {
    state.programs.translator = 'off';
    await choosing();
    expect(await bar().findByText(/These will wait: Ollama isn’t running/)).toBeVisible();
  });

  it('asks for a folder first', async () => {
    for (const t of state.titles) t.subsAllowed = false;
    await choosing();
    expect(bar().getByText(/First choose where JavVault may save subtitles/)).toBeVisible();
    expect(bar().getByRole('link', { name: 'Settings' })).toHaveAttribute(
      'href',
      '/settings#subtitles',
    );
  });
});

describe('the title page', () => {
  const page = async (over: Parameters<typeof card>[0], english: (boolean | null)[]) => {
    state.titles = [needy(1, { parts: english.length, noEnglish: 1, ...over })];
    state.files['ABC-101'] = english.map((e, i) => part(i + 1, { english: e }));
    const r = open('/title/ABC-101');
    await screen.findByRole('heading', { name: 'Preview' });
    return r;
  };

  it('makes them for one title, first in line', async () => {
    const { user } = await page({ noEnglish: 2, noEnglishSeconds: 4200 }, [true, false, false]);
    expect(screen.getByTestId('title-subtitles')).toHaveTextContent(
      'English subtitles are missing for parts 2 and 3. Making them takes about 7 min.',
    );
    expect(screen.getAllByText('English', { selector: '.badge' })).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Make English subtitles' }));
    await waitFor(() =>
      expect(posted('/subtitles/add')).toEqual([{ titles: ['ABC-101'], first: true }]),
    );
    expect(await screen.findByText('Making subtitles…')).toBeVisible();
    expect(await screen.findByRole('link', { name: 'Subtitles: waiting' })).toHaveAttribute(
      'href',
      '/queue',
    );
  });

  it('offers to carry on when the queue is stopped', async () => {
    state.subtitles = subtitleList([], { stopped: true });
    const { user } = await page({}, [false]);
    await user.click(screen.getByRole('button', { name: 'Make English subtitles' }));
    await user.click(await screen.findByRole('button', { name: 'Carry on' }));
    await waitFor(() => expect(posted('/subtitles/carry-on')).toHaveLength(1));
  });

  it('gives no time before this PC’s speed is known', async () => {
    state.subtitles = subtitleList([], { speed: null });
    await page({ noEnglishSeconds: 4200 }, [false]);
    expect(screen.getByTestId('title-subtitles')).toHaveTextContent(
      /^There are no English subtitles yet\.$/,
    );
  });

  it('shows what went wrong', async () => {
    state.subtitles = subtitleList([
      queuedVideo(1, { title: 'ABC-101', part: 2, parts: 2, state: 'look', reason: 'No speech.' }),
    ]);
    await page({ subs: 'look' }, [true, false]);
    expect(await screen.findByText('Part 2: No speech.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Try the subtitles again' })).toBeEnabled();
  });

  it('points to Settings when the folder isn’t allowed', async () => {
    await page({ subsAllowed: false }, [false]);
    expect(screen.getByRole('link', { name: 'Allow it in Settings' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Make English subtitles' })).toBeNull();
  });

  it('has nothing to say when it is off, or when all is there', async () => {
    await page({ noEnglish: 0 }, [true]);
    expect(screen.getByTestId('title-subtitles')).toBeEmptyDOMElement();
  });
});

describe('the queue', () => {
  const now = { ...queuedVideo(1, { title: 'ABC-103', name: 'ABC-103', parts: 2 }) };
  const work = { ...now, step: 'translating' as const, done: 120, total: 191, elapsed: 0 };

  it('shows the work, what waits per title, and what needs a look', async () => {
    state.subtitles = subtitleList(
      [
        now,
        queuedVideo(2, { ...now, id: 2, part: 2 }),
        queuedVideo(3, { parts: 2 }),
        queuedVideo(4, { parts: 2, part: 2 }),
        queuedVideo(5, { name: 'BAD-1', state: 'look', reason: 'No speech was found.' }),
        queuedVideo(6, { name: 'BAD-2', state: 'look', reason: 'Gone.' }),
        queuedVideo(7, { name: 'OK-1', state: 'done' }),
      ],
      { now: work },
    );
    const { user } = open('/queue');
    expect(await screen.findByText(/1 of 7 videos done · about 20 min left/)).toBeVisible();
    expect(within(screen.getByTestId('subtitle-work')).getByText('120 / 191 lines')).toBeVisible();
    expect(screen.getByRole('progressbar', { name: 'Translating' })).toHaveAttribute(
      'aria-valuenow',
      '120',
    );
    expect(screen.getByText('2 videos · about 10 min')).toBeVisible();
    expect(screen.getByRole('link', { name: /Queue.*2 need a look/ })).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Try again for BAD-1 part 1' }));
    await user.click(screen.getByRole('button', { name: 'Try all again' }));
    await waitFor(() => expect(posted('/subtitles/retry')).toEqual([{ ids: [5] }, {}]));
    await user.click(screen.getByRole('button', { name: 'Remove DSVR-101' }));
    await waitFor(() => expect(posted('/subtitles/remove')).toEqual([{ ids: [3, 4] }]));
  });

  it.each([
    [180, 7],
    [900, 5], // longer than expected: only the next one is left
  ])('counts down while a video is made (%i s: %i min)', async (elapsed, min) => {
    const items = [now, queuedVideo(2, { ...now, id: 2, part: 2 })];
    state.subtitles = subtitleList(items, { now: { ...work, elapsed } });
    open('/queue');
    expect(await screen.findByText(`0 of 2 videos done · about ${min} min left.`)).toBeVisible();
  });

  it('gives no time before this PC’s speed is known', async () => {
    const items = [now, queuedVideo(2)];
    state.subtitles = subtitleList(items, { now: work, speed: null });
    open('/queue');
    expect(
      await screen.findByText('0 of 2 videos done. The time left is known after this video.'),
    ).toBeVisible();
    expect(screen.queryByText(/about/)).toBeNull();
  });

  it('stops, and carries on', async () => {
    state.subtitles = subtitleList([now], { now: { ...work, step: 'transcribing' } });
    const { user } = open('/queue');
    await user.click(await screen.findByRole('button', { name: 'Stop' }));
    expect(await screen.findAllByText('Stopped. 1 video is waiting.')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Clear the list' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Carry on' }));
    expect(await screen.findByRole('button', { name: 'Stop' })).toBeVisible();
  });

  it('says what it is waiting for', async () => {
    state.subtitles = subtitleList([now], { problem: 'Ollama isn’t running.' });
    open('/queue');
    const text = 'Waiting: Ollama isn’t running. It carries on by itself.';
    expect(await screen.findAllByText(text)).toHaveLength(2); // also read out
  });

  it('starts choosing titles, and can be cleared', async () => {
    state.subtitles = subtitleList([queuedVideo(7, { state: 'done' })]);
    const { user } = open('/queue');
    expect(
      await screen.findAllByText(/^Finished. 1 video has new English subtitles./),
    ).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Clear the list' }));
    expect(await screen.findByText('Nothing in the queue.')).toBeVisible();
    await user.click(screen.getByRole('link', { name: 'Choose titles' }));
    expect(await screen.findByTestId('select-bar')).toBeVisible();
    expect(cards()).toContain('ENG-1');
  });

  it('keeps what was ticked, also when adding them fails', async () => {
    const { user } = await choosing();
    await user.click(cover('ABC-101'));
    server.use(
      http.post('*/api/subtitles/add', () => HttpResponse.json({ error: 'Busy' }, { status: 503 })),
    );
    await user.click(bar().getByRole('button', { name: 'Make 1 subtitle' }));
    expect(await screen.findByText('Busy')).toBeVisible();
    expect(bar().getByText('1 title')).toBeVisible();
    await user.click(screen.getByRole('link', { name: 'Queue' }));
    await user.click(await screen.findByRole('link', { name: 'Choose titles' }));
    expect(ticked()).toEqual(['ABC-101']);
  });

  it('keeps the keyboard on the page when a row goes away', async () => {
    state.subtitles = subtitleList([queuedVideo(5, { state: 'look', reason: 'Gone.' })]);
    const { user } = open('/queue');
    await user.click(await screen.findByRole('button', { name: /^Remove/ }));
    await waitFor(() => expect(screen.getByText('Nothing in the queue.')).toHaveFocus());
  });

  it('is not on the page while it is off and empty', async () => {
    state.subtitles = subtitleList([], { enabled: false });
    open('/queue');
    await screen.findByRole('heading', { name: 'Details and covers' });
    expect(screen.queryByRole('heading', { name: 'English subtitles' })).toBeNull();
  });
});

describe('settings', () => {
  it('turns it on, and allows a folder', async () => {
    state.subtitles = subtitleList([], { enabled: false });
    const { user } = open('/settings');
    const box = await screen.findByRole('checkbox', { name: /^Make English subtitles/ });
    expect(box).not.toBeChecked();
    expect(screen.queryByText('What it needs')).toBeNull();
    await user.click(box);
    expect(await screen.findByText(/WhisperJAV: found/)).toBeVisible();
    expect(screen.getByText(/Tick at least one folder/)).toBeVisible();
    await user.click(
      screen.getByRole('checkbox', { name: /E:\\movies.*2 videos without English/ }),
    );
    await waitFor(() =>
      expect(posted('/folders/change')).toEqual([{ path: 'E:\\movies', addSubtitles: true }]),
    );
    await waitFor(() => expect(screen.queryByText(/Tick at least one folder/)).toBeNull());
  });

  it('takes another translator, tests it, and goes back', async () => {
    const { user } = open('/settings');
    const list = await screen.findByRole('combobox', { name: 'Translator' });
    expect(list).toHaveDisplayValue(/^PLaMo/);
    await user.selectOptions(list, 'gemma3:4b');
    await waitFor(() =>
      expect(posted('/subtitles/change')).toEqual([{ provider: null, model: 'gemma3:4b' }]),
    );
    expect(await screen.findByText(/gemma3:4b is on this PC/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Test it' }));
    expect(await screen.findByText('Welcome.')).toBeVisible();
    expect(screen.getByText('No usable answer.')).toBeVisible();
    await user.selectOptions(list, 'Another model…');
    await user.type(screen.getByRole('textbox', { name: 'Name of the model' }), 'big:27b{Enter}');
    expect(await screen.findByText('The translator (big:27b) isn’t on this PC yet.')).toBeVisible();
    expect(list).toHaveDisplayValue('big:27b');
    expect(screen.getByRole('button', { name: 'Download the translator' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Test it' })).toBeNull();
    await user.selectOptions(list, list.querySelector('option') as HTMLOptionElement);
    await waitFor(() =>
      expect(posted('/subtitles/change').at(-1)).toEqual({ provider: null, model: null }),
    );
  });

  it('takes a cloud service with an API key, and another model of it', async () => {
    const { user } = open('/settings');
    const list = await screen.findByRole('combobox', { name: 'Translator' });
    await user.selectOptions(list, 'DeepSeek');
    expect(await screen.findByText(/^DeepSeek needs an API key/)).toBeVisible();
    expect(screen.queryByText(/^Ollama: running/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Test it' })).toBeNull();
    const key = screen.getByLabelText('DeepSeek API key');
    expect(key).toHaveAttribute('type', 'password');
    await user.type(key, 'wrong-key{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('doesn’t accept');
    await user.clear(key);
    await user.type(key, 'sk-right{Enter}');
    expect(await screen.findByText('DeepSeek API key: saved.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Test it' })).toBeVisible();
    const model = screen.getByRole('combobox', { name: 'DeepSeek model' });
    await user.clear(model);
    await user.type(model, 'deepseek-v4-pro{Enter}');
    await user.click(await screen.findByRole('button', { name: 'Back to deepseek-flash' }));
    await waitFor(() => expect(model).toHaveValue('deepseek-flash'));
    expect(posted('/subtitles/change')).toEqual([
      { provider: 'deepseek' },
      { account: { provider: 'deepseek', key: 'wrong-key' } },
      { account: { provider: 'deepseek', key: 'sk-right' } },
      { account: { provider: 'deepseek', model: 'deepseek-v4-pro' } },
      { account: { provider: 'deepseek', model: null } },
    ]);
    await user.click(screen.getByRole('button', { name: 'Remove key' }));
    expect(await screen.findByLabelText('DeepSeek API key')).toHaveValue('');
  });

  it('shows what is used of the free characters of DeepL', async () => {
    server.use(
      http.get('*/api/subtitles/cloud-models', () =>
        HttpResponse.json({ models: [], usage: { used: 12345, limit: 500000 } }),
      ),
    );
    const { user } = open('/settings');
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Translator' }), 'DeepL');
    await user.type(await screen.findByLabelText('DeepL API key'), 'made-up:fx{Enter}');
    expect(await screen.findByText(/^12,345 of 500,000 characters used/)).toBeVisible();
    expect(screen.queryByRole('combobox', { name: 'DeepL model' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Test it' })).toBeVisible();
  });

  it('takes another command, says what it left out, and goes back', async () => {
    const { user } = open('/settings');
    await user.click(await screen.findByText(/^WhisperJAV command: /));
    const box = await screen.findByRole('textbox', { name: 'WhisperJAV command' });
    const save = screen.getByRole('button', { name: 'Save command' });
    expect(save).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Back to JavVault’s own' })).toBeNull();
    await user.clear(box);
    await user.type(box, 'whisperjav --mode fast --output-dir x');
    await user.click(save);
    expect(await screen.findByText(/^Saved. Left out.*--output-dir\.$/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Back to JavVault’s own' }));
    await waitFor(() => expect(box).toHaveValue(state.programs.defaults.command));
    expect(posted('/subtitles/change').at(-1)).toEqual({ command: null });
  });

  it('keeps a command WhisperJAV refuses in the box, with the reason', async () => {
    server.use(
      http.post('*/api/subtitles/change', () =>
        HttpResponse.json({ error: 'WhisperJAV doesn’t know --nope.' }, { status: 400 }),
      ),
    );
    const { user } = open('/settings');
    await user.click(await screen.findByText(/^WhisperJAV command: /));
    const box = await screen.findByRole('textbox', { name: 'WhisperJAV command' });
    await user.type(box, ' --nope');
    await user.click(screen.getByRole('button', { name: 'Save command' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('doesn’t know --nope');
    expect(box).toHaveValue(`${state.programs.command} --nope`);
  });

  it('offers a NAS too', async () => {
    const [folder] = state.settings.folders;
    if (folder) Object.assign(folder, { path: '\\\\nas\\video' });
    open('/settings');
    expect(
      await screen.findByRole('checkbox', { name: /nas\\video.*without English/ }),
    ).toBeEnabled();
  });

  it('fetches the translator, and says what else is missing', async () => {
    Object.assign(state.programs, { whisperjav: false, translator: 'missing' });
    const { user } = open('/settings');
    expect(await screen.findByText(/can’t find WhisperJAV/)).toBeVisible();
    state.programs = { ...state.programs, download: { percent: 38.4, error: null } };
    await user.click(screen.getByRole('button', { name: 'Download the translator' }));
    expect(await screen.findByText('38%')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
  });
});
