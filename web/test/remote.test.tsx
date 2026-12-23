/** The app on a phone or tablet. How it looks and really plays is tested in e2e/remote.spec.ts. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { BrowserRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WatchPart } from '../src/api/types';
import {
  forgetPhone,
  likelyPlays,
  pickSubtitles,
  placeOf,
  rememberPlays,
  savePlace,
  saveSubtitleChoice,
  saveView,
  subtitleChoice,
  viewFor,
  vlcLink,
  whyNot,
} from '../src/lib/remote';
import { useSession } from '../src/lib/session';
import { usePrefs } from '../src/lib/store';
import { RemoteStart } from '../src/remote/SignIn';
import { screenSize } from './screen';
import { calls, clip, part, server, state } from './server';

let signedIn = true;
/** What signing in answers, or null when it works. */
let refusal: Record<string, unknown> | null = null;
/** What the PC says about a video that failed. */
let videoStatus = 206;

const watchPart = (n: number, over: Partial<WatchPart> = {}): WatchPart => ({
  url: `/api/video/SAVR-271/${n}`,
  link: `/api/video/SAVR-271/${n}/SAVR-271-${n + 1}.mp4?e=1&s=x`,
  layout: 'sbs',
  subtitles: [{ label: 'English', lang: 'en', url: '/api/subtitles/SAVR-271/0' }],
  ...over,
});
let watch: WatchPart[];

const media = { play: vi.fn(async () => undefined), pause: vi.fn(), load: vi.fn() };
const html = document.documentElement;

beforeEach(() => {
  signedIn = true;
  refusal = null;
  videoStatus = 206;
  watch = [watchPart(0), watchPart(1)];
  screenSize.size = [390, 844];
  html.setAttribute('data-remote', '');
  usePrefs.setState({ scope: 'both' });
  useSession.setState({ signedIn: null, ended: false });
  for (const m of Object.values(media)) m.mockClear();
  Object.assign(HTMLMediaElement.prototype, media);
  vi.stubGlobal('MediaError', { MEDIA_ERR_ABORTED: 1, MEDIA_ERR_NETWORK: 2 });
  server.use(
    http.get('*/api/session', () => HttpResponse.json({ signedIn })),
    http.post('*/api/session', async ({ request }) => {
      calls.push({ url: '/api/session', body: await request.json() });
      return refusal
        ? HttpResponse.json(refusal, { status: 401 })
        : HttpResponse.json({ signedIn: true });
    }),
    http.get('*/api/titles/:id/watch', () => HttpResponse.json({ parts: watch })),
    http.get('*/api/subtitles/:id/:n', () =>
      HttpResponse.json({ cues: [[10, 20, 'Hello there']] }),
    ),
    http.get('*/api/video/:id/:n', () => new HttpResponse(null, { status: videoStatus })),
  );
});
afterEach(() => {
  html.removeAttribute('data-remote');
  html.removeAttribute('data-discreet-kept');
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

let currentClient: QueryClient;
function open(url: string) {
  window.history.replaceState(null, '', url);
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY, retry: false } },
  });
  currentClient = client;
  render(
    <QueryClientProvider client={client}>
      <BrowserRouter useTransitions={false}>
        <RemoteStart />
      </BrowserRouter>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}
const layers = () => (window.history.state?.usr?.layers ?? []) as string[];
const goBack = () => act(() => window.history.back());

describe('signing in', () => {
  it('asks for the PIN and explains what is wrong with it', async () => {
    signedIn = false;
    const user = open('/');
    const field = await screen.findByLabelText('PIN from the PC');
    const go = () => user.click(screen.getByRole('button', { name: 'Sign in' }));
    await user.type(field, '12');
    await go();
    expect(screen.getByTestId('pin-error')).toHaveTextContent('Type the 6 digits');
    expect(calls).toEqual([]);

    refusal = { problem: 'pin', left: 3 };
    await user.clear(field);
    await user.type(field, '123456');
    await go();
    await waitFor(() =>
      expect(screen.getByTestId('pin-error')).toHaveTextContent('That PIN isn’t right. It’s on'),
    );
    refusal = { problem: 'pin', left: 1 };
    await go();
    await waitFor(() => expect(screen.getByTestId('pin-error')).toHaveTextContent('One more try'));
    refusal = { problem: 'wait', wait: 600 };
    await go();
    await waitFor(() =>
      expect(screen.getByTestId('pin-error')).toHaveTextContent(
        'Too many wrong PINs. Try again at',
      ),
    );
    const button = screen.getByRole('button', { name: 'Sign in' });
    expect(button).toBeDisabled();
    // The button comes back by itself.
    await waitFor(() => expect(button).toBeEnabled(), { timeout: 2000 });
    refusal = null;
    await go();
    expect(await screen.findByTestId('toolbar')).toBeInTheDocument();
    expect(calls.at(-1)?.body).toEqual({ pin: '123456' });
  });

  it('offers to try again when the PC can’t be reached', async () => {
    server.use(http.get('*/api/session', () => HttpResponse.error(), { once: true }));
    const user = open('/');
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('toolbar')).toBeInTheDocument();
    expect(screen.queryByTestId('pin-form')).toBeNull();
  });

  it('uses the code from the PC’s screen once, and never keeps it in the address', async () => {
    open('/#k=secret_code');
    expect(await screen.findByTestId('toolbar')).toBeInTheDocument();
    expect(calls[0]).toEqual({ url: '/api/session', body: { code: 'secret_code' } });
    expect(window.location.href).not.toContain('secret');
  });

  it('says so when the code was used already', async () => {
    signedIn = false;
    refusal = { error: 'That code was used already.', problem: 'code' };
    open('/#k=old');
    expect(await screen.findByTestId('pin-error')).toHaveTextContent('used already');
  });

  it('goes back to the PIN when the PC made a new one', async () => {
    const user = open('/');
    await screen.findByTestId('toolbar');
    server.use(
      http.get('*/api/titles/:id', () => HttpResponse.json({ error: 'x' }, { status: 401 })),
    );
    await user.click((await screen.findAllByTestId('cover-card'))[0] as HTMLElement);
    expect(await screen.findByTestId('pin-error')).toHaveTextContent('the PIN was changed');
  });
});

describe('the library on a phone', () => {
  it('has a few buttons at the bottom, and nothing that changes the library', async () => {
    const user = open('/');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(
      within(nav)
        .getAllByRole('link')
        .map((l) => l.textContent),
    ).toEqual(['Library', 'Actresses']);
    expect(
      within(nav)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Discreet', 'More']);
    await waitFor(() => expect(document.title).toBe('Library'));
    await user.click(within(nav).getByRole('link', { name: 'Actresses' }));
    expect(await screen.findAllByTestId('actress-card')).toHaveLength(2);
    expect(document.title).toBe('Library');
  });

  it('keeps filters when Back closes their panel', async () => {
    const user = open('/');
    await user.click(await screen.findByRole('button', { name: 'Filters' }));
    const sheet = await screen.findByTestId('filters-sheet');
    expect(layers()).toHaveLength(1);
    await user.click(within(sheet).getByRole('button', { name: 'Maker' }));
    await user.click(within(sheet).getByText('Maker Two'));
    expect(within(sheet).getByRole('button', { name: 'Show 1 title' })).toBeInTheDocument();
    goBack();
    await waitFor(() => expect(screen.queryByTestId('filters-sheet')).toBeNull());
    await waitFor(() => expect(window.location.search).toBe('?maker=Maker+Two'));
    expect(screen.getAllByTestId('cover-card')).toHaveLength(1);
    expect(screen.getByRole('button', { name: /^Filters/ })).toHaveFocus();
  });

  it('sorts in a panel, and changes the theme under More', async () => {
    const user = open('/');
    await user.click(await screen.findByRole('button', { name: 'Sort and size' }));
    await user.click(await screen.findByRole('radio', { name: 'ID' }));
    expect(window.location.search).toContain('sort=id');
    await user.click(screen.getByRole('radio', { name: 'Small' }));
    expect(usePrefs.getState().density).toBe('s');
    await user.click(
      within(screen.getByTestId('sort-sheet')).getByRole('button', { name: 'Close' }),
    );
    await waitFor(() => expect(screen.queryByTestId('sort-sheet')).toBeNull());
    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.click(await screen.findByRole('radio', { name: 'Light' }));
    expect(html.dataset.theme).toBe('light');
  });

  it('keeps discreet mode in a cookie too, and blurs a page that isn’t on screen', async () => {
    const user = open('/');
    await user.click(await screen.findByRole('button', { name: 'Discreet' }));
    await waitFor(() => expect(calls).toContainEqual({ url: '/api/discreet', body: { on: true } }));
    act(() => void window.dispatchEvent(new Event('pagehide')));
    expect(html).toHaveAttribute('data-away');
    act(() => void window.dispatchEvent(new Event('pageshow')));
    expect(html).not.toHaveAttribute('data-away');
  });

  it('ends up with the last choice in the cookie when discreet is tapped twice', async () => {
    let answer = () => undefined as undefined;
    let kept = false;
    server.use(
      http.post('*/api/discreet', async ({ request }) => {
        const { on } = (await request.json()) as { on: boolean };
        // The first one takes its time.
        if (on) await new Promise<void>((done) => (answer = () => void done() as undefined));
        kept = on;
        calls.push({ url: '/api/discreet', body: { on } });
        return HttpResponse.json({ ok: true });
      }),
    );
    const user = open('/');
    const button = await screen.findByRole('button', { name: 'Discreet' });
    await user.click(button);
    await user.click(button);
    await new Promise((r) => setTimeout(r, 50));
    answer();
    await waitFor(() =>
      expect(calls.filter((c) => c.url === '/api/discreet').map((c) => c.body)).toEqual([
        { on: true },
        { on: false },
      ]),
    );
    expect(kept).toBe(false);
    await waitFor(() => expect(html).not.toHaveAttribute('data-discreet-kept'));
  });

  it('says so when the PC can’t be reached', async () => {
    server.use(http.get('*/api/status', () => HttpResponse.error()));
    open('/');
    const strip = await screen.findByTestId('offline-strip');
    expect(within(strip).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('sends addresses it doesn’t have to the library', async () => {
    open('/settings');
    await screen.findByTestId('toolbar');
    expect(window.location.pathname).toBe('/');
  });

  it.each([
    [[844, 390], false],
    [[820, 1180], true],
    [[1180, 820], true],
  ] as const)('shows the switch in the rail only with room for it: %s', async (size, inRail) => {
    screenSize.size = [...size];
    open('/');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(within(nav).queryByTestId('scope-switch') !== null).toBe(inRail);
    expect(screen.getAllByTestId('scope-switch')).toHaveLength(1);
  });
});

describe('a title on a phone', () => {
  it('opens panels and pictures on top of each other; Back closes one at a time', async () => {
    const user = open('/');
    const cards = await screen.findAllByTestId('cover-card');
    await user.click(cards.find((c) => c.dataset.id === 'SAVR-271') as HTMLElement);
    const page = await screen.findByTestId('detail');
    expect(await within(page).findByRole('button', { name: 'Play part 1' })).toBeInTheDocument();
    // Nothing of the PC's own page.
    for (const name of [/Show in/, /Fix/, /Explorer/, /Play on/]) {
      expect(within(page).queryByRole('button', { name })).toBeNull();
    }
    await user.click(within(page).getByRole('button', { name: 'All 12 pictures of part 1' }));
    const sheet = await screen.findByTestId('part-sheet');
    await user.click(within(sheet).getAllByRole('button', { name: /Frame at/ })[1] as HTMLElement);
    const viewer = await screen.findByRole('dialog', { name: 'Picture viewer' });
    expect(viewer).toHaveTextContent('frame 2 of 12');
    const swipe = (from: number, to: number, y = 0) => {
      fireEvent.touchStart(viewer, { touches: [{ clientX: from, clientY: 0 }] });
      fireEvent.touchEnd(viewer, { changedTouches: [{ clientX: to, clientY: y }] });
    };
    swipe(300, 100);
    expect(viewer).toHaveTextContent('frame 3 of 12');
    swipe(100, 300);
    expect(viewer).toHaveTextContent('frame 2 of 12');
    swipe(100, 110); // a tap
    swipe(100, 300, 400); // up or down
    expect(viewer).toHaveTextContent('frame 2 of 12');
    expect(layers()).toHaveLength(2);
    await user.click(within(viewer).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(layers()).toHaveLength(1));
    expect(screen.getByTestId('part-sheet')).toBeInTheDocument();
    goBack();
    await waitFor(() => expect(screen.queryByTestId('part-sheet')).toBeNull());
    goBack();
    await waitFor(() => expect(screen.queryByTestId('detail')).toBeNull());
  });

  it('goes to the next title and back to the library', async () => {
    const user = open('/');
    await user.click((await screen.findAllByTestId('cover-card'))[0] as HTMLElement);
    const first = window.location.pathname;
    await user.click(await screen.findByRole('button', { name: 'Next title' }));
    expect(window.location.pathname).not.toBe(first);
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(window.location.pathname).toBe('/'));
  });

  it('offers to go on where the video was left', async () => {
    savePlace('SAVR-271', 1, 125, 600);
    const user = open('/title/SAVR-271');
    await user.click(await screen.findByRole('button', { name: /^(?!.*frame).*2:05/i }));
    expect(window.location.pathname).toBe('/title/SAVR-271/play/2');
  });

  it('says so when a title is gone', async () => {
    open('/title/NOPE-1');
    expect(await screen.findByText('Title not found')).toBeInTheDocument();
  });
});

describe('the player', () => {
  const video = () => document.querySelector('video') as HTMLVideoElement;
  /** jsdom plays nothing: the tests say what the video does. */
  function set(values: Partial<Record<keyof HTMLVideoElement, unknown>>) {
    for (const [k, value] of Object.entries(values)) {
      Object.defineProperty(video(), k, { value, configurable: true, writable: true });
    }
  }
  async function start(url = '/title/SAVR-271') {
    const user = open(url);
    await user.click(await screen.findByTestId('play-here'));
    await screen.findByTestId('player-play');
    set({ duration: 600, videoWidth: 8192, videoHeight: 4096, paused: false, currentTime: 0 });
    fireEvent.loadedMetadata(video());
    fireEvent.play(video());
    return user;
  }

  it('plays at once, one eye, with its own controls', async () => {
    const user = await start();
    expect(media.play).toHaveBeenCalled();
    expect(video()).toHaveAttribute('src', '/api/video/SAVR-271/0');
    expect(document.querySelector('.player-eye')).toHaveAttribute('data-layout', 'sbs');
    expect(screen.getByTestId('player-stage')).toHaveAttribute('data-view', 'whole');
    await user.click(screen.getByRole('button', { name: 'Fill screen' }));
    expect(screen.getByTestId('player-stage')).toHaveAttribute('data-view', 'fill');
    expect(viewFor('upright')).toBe('fill');
    await user.click(screen.getByRole('button', { name: 'Forward 10 seconds' }));
    expect(video().currentTime).toBe(10);
    fireEvent.change(screen.getByRole('slider', { name: 'Position' }), { target: { value: '90' } });
    expect(video().currentTime).toBe(90);
    expect(screen.getByRole('slider')).toHaveAttribute(
      'aria-valuetext',
      '1 minute 30 seconds of 10 minutes 0 seconds',
    );
    await user.click(screen.getByRole('button', { name: 'Back 10 seconds' }));
    expect(video().currentTime).toBe(80);
    await user.click(screen.getByRole('button', { name: 'Pause' }));
    expect(media.pause).toHaveBeenCalled();
    fireEvent.pause(video());
    expect(placeOf('SAVR-271')).toMatchObject({ part: 0, t: 80 });
    await user.click(screen.getByRole('button', { name: 'Sound off' }));
    expect(screen.getByRole('button', { name: 'Sound on' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('player')).toBeNull());
    // Only the player: the title it was opened from is still there.
    expect(window.location.pathname).toBe('/title/SAVR-271');
    expect(screen.getByTestId('detail')).toBeInTheDocument();
  });

  it('keeps the sound off for the next part, and remembers where to go on', async () => {
    const user = await start();
    await user.click(screen.getByRole('button', { name: 'Sound off' }));
    video().currentTime = 600;
    fireEvent.ended(video());
    expect(placeOf('SAVR-271')).toMatchObject({ part: 1, t: 0 });
    await user.click(screen.getByRole('button', { name: 'Play now' }));
    await waitFor(() => expect(video()).toHaveAttribute('src', '/api/video/SAVR-271/1'));
    expect(video().muted).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Close' }));
    const again = await screen.findByRole('button', { name: 'Continue with part 2' });
    // Focus is back where the player was opened.
    expect(again).toHaveFocus();
  });

  it('never starts the next part on a phone that was locked', async () => {
    await start();
    const see = (state: string) => {
      Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
    };
    fireEvent.ended(video());
    expect(screen.getByTestId('player-next')).toBeInTheDocument();
    media.play.mockClear();
    see('hidden');
    expect(screen.queryByTestId('player-next')).toBeNull();
    fireEvent.click(screen.getByTestId('player-play'));
    expect(media.play).not.toHaveBeenCalled();
    see('visible');
  });

  it('shows subtitles over the picture and remembers the choice', async () => {
    const user = await start();
    await user.click(screen.getByRole('button', { name: 'Subtitles: off' }));
    await user.click(screen.getByRole('button', { name: 'English' }));
    video().currentTime = 12;
    fireEvent.timeUpdate(video());
    expect(await screen.findByTestId('player-subs-line')).toHaveTextContent('Hello there');
    video().currentTime = 20;
    fireEvent.timeUpdate(video());
    expect(screen.queryByTestId('player-subs-line')).toBeNull();
    expect(subtitleChoice()).toEqual({ label: 'English', lang: 'en' });
  });

  it('keeps the subtitles on when this video has another name for them', async () => {
    localStorage.setItem('jav-vr-subtitles', '"English"'); // how it was kept before
    expect(subtitleChoice()).toMatchObject({ label: 'English' });
    saveSubtitleChoice({ label: 'English 2', lang: 'en' });
    await start();
    expect(screen.getByRole('button', { name: 'Subtitles: English' })).toBeInTheDocument();
  });

  it('keeps playing when a part is added meanwhile', async () => {
    const files = state.files['SAVR-271'] ?? [];
    state.files['SAVR-271'] = files.slice(0, 1);
    const client = await start().then(() => currentClient);
    media.load.mockClear();
    state.files['SAVR-271'] = files;
    await act(() => client.invalidateQueries());
    expect(await screen.findByTestId('player-part')).toBeInTheDocument();
    expect(video()).toHaveAttribute('src', '/api/video/SAVR-271/0');
    expect(media.load).not.toHaveBeenCalled();
  });

  it('puts the focus on a problem, and nothing behind it can be used', async () => {
    const user = await start();
    videoStatus = 500;
    set({ error: { code: 4 } });
    fireEvent.error(video());
    const notice = await screen.findByTestId('player-notice');
    expect(notice).toHaveFocus();
    expect(screen.getByTestId('player-controls')).toHaveAttribute('inert');
    await user.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(screen.getByTestId('player-controls')).not.toHaveAttribute('inert');
    expect(screen.getByTestId('player')).toHaveFocus();
  });

  it('goes on with the next part, unless told not to', async () => {
    const user = await start();
    fireEvent.ended(video());
    expect(screen.getByTestId('player-next')).toHaveTextContent('Part 2 starts in 5');
    await user.click(
      within(screen.getByTestId('player-next')).getByRole('button', { name: /Cancel|Stay/ }),
    );
    expect(screen.queryByTestId('player-next')).toBeNull();
    await user.click(screen.getByTestId('player-part'));
    await user.click(within(screen.getByTestId('player')).getByRole('button', { name: /^Part 2/ }));
    await waitFor(() => expect(video()).toHaveAttribute('src', '/api/video/SAVR-271/1'));
    fireEvent.ended(video());
    await waitFor(() => expect(screen.queryByTestId('player')).toBeNull());
    expect(screen.getByTestId('detail')).toBeInTheDocument();
  });

  it('says it can’t play a video the browser refuses, and offers VLC', async () => {
    const user = await start();
    set({ error: { code: 4 } });
    fireEvent.error(video());
    const box = await screen.findByTestId('cant-play');
    expect(box).toHaveTextContent('It’s 8K. Most phone browsers can’t show that.');
    expect(screen.getByTestId('open-vlc')).toHaveAttribute('href', expect.stringMatching(/^vlc:/));
    await user.click(screen.getByText('Open it by hand'));
    const address = screen.getByLabelText<HTMLInputElement>('Address of this video');
    expect(address.value).toMatch(/^http:.*\/SAVR-271-1\.mp4\?e=1&s=x$/);
    expect(await likelyPlays(part(1))).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Try again here' }));
    expect(screen.queryByTestId('cant-play')).toBeNull();
  });

  it('notices sound without a picture', async () => {
    await start();
    set({ videoWidth: 0, seeking: false });
    for (const t of [0.1, 1, 3]) {
      video().currentTime = t;
      fireEvent.timeUpdate(video());
    }
    expect(await screen.findByTestId('cant-play')).toBeInTheDocument();
  });

  it.each([
    [410, 4, 'Is its drive or NAS turned on?'],
    [500, 4, 'The PC couldn’t open this video.'],
    [206, 2, 'Lost the connection to the PC.'],
  ])('tells other problems apart: %i', async (status, code, text) => {
    await start();
    videoStatus = status;
    set({ error: { code } });
    fireEvent.error(video());
    expect(await screen.findByText(new RegExp(text.replace('?', '\\?')))).toBeInTheDocument();
    expect(screen.queryByTestId('cant-play')).toBeNull();
  });

  it('asks for the PIN when the sign-in ended meanwhile', async () => {
    await start();
    videoStatus = 401;
    set({ error: { code: 4 } });
    fireEvent.error(video());
    expect(await screen.findByTestId('pin-form')).toBeInTheDocument();
  });

  it('is silent in discreet mode, and waits for a tap after a reload', async () => {
    usePrefs.setState({ discreet: true });
    savePlace('SAVR-271', 0, 200, 600);
    open('/title/SAVR-271/play/1');
    expect(await screen.findByRole('button', { name: 'Sound on' })).toBeInTheDocument();
    expect(media.play).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();
    expect(screen.getByRole('slider')).toHaveValue('200');
  });

  it('has nothing to cut off an ordinary video, and says when a part is gone', async () => {
    state.titles.push(clip({ id: 'ABC-200' }));
    state.files['ABC-200'] = [part(1, { layout: 'flat' })];
    watch = [watchPart(0, { layout: 'flat', subtitles: [] })];
    await start('/title/ABC-200');
    expect(screen.queryByTestId('player-view')).toBeNull();
    expect(screen.queryByTestId('player-subs')).toBeNull();
  });

  it('says when a part isn’t there', async () => {
    open('/title/SAVR-271/play/9');
    expect(await screen.findByText('This part isn’t there any more.')).toBeInTheDocument();
  });
});

describe('what a phone remembers', () => {
  it('keeps places, except the start and the end of a video', () => {
    savePlace('A-1', 0, 10, 600);
    expect(placeOf('A-1')).toBeNull();
    savePlace('A-1', 0, 300, 600);
    expect(placeOf('A-1')).toMatchObject({ part: 0, t: 300 });
    savePlace('A-1', 1, 590, 600); // another part
    expect(placeOf('A-1')).toMatchObject({ part: 0 });
    savePlace('A-1', 0, 590, 600);
    expect(placeOf('A-1')).toBeNull();
    localStorage.setItem('jav-vr-places', '{broken');
    expect(placeOf('A-1')).toBeNull();
  });

  it('finds the subtitles that fit the last choice', () => {
    const sub = (label: string, lang: string) => ({ label, lang, url: `/${label}` });
    const all = [sub('Japanese', 'ja'), sub('English', 'en'), sub('English 2', 'en')];
    const pick = (label: string, lang: string) => pickSubtitles(all, { label, lang })?.label;
    expect(pick('English 2', 'en')).toBe('English 2');
    expect(pick('English 3', 'en')).toBe('English');
    expect(pick('Subtitles', 'unknown')).toBe('English');
    expect(pick('Korean', 'ko')).toBeUndefined();
    expect(pickSubtitles(all, null)).toBeNull();
  });

  it('forgets it all when signing out', () => {
    savePlace('A-1', 0, 300, 600);
    saveView('sideways', 'whole');
    localStorage.setItem('other', '1');
    forgetPhone();
    expect(Object.keys(localStorage)).toEqual(['other']);
    expect(viewFor('sideways')).toBe('fill');
  });

  it('guesses what plays from the browser and from what happened before', async () => {
    const decodingInfo = vi.fn(async () => ({ supported: false }));
    vi.stubGlobal('navigator', {
      ...navigator,
      userAgent: '',
      mediaCapabilities: { decodingInfo },
    });
    expect(await likelyPlays(part(1))).toBe(false);
    decodingInfo.mockRejectedValueOnce(new Error('odd'));
    expect(await likelyPlays(part(1))).toBe(true);
    expect(await likelyPlays(part(1, { vcodec: 'wmv3' }))).toBe(false);
    decodingInfo.mockResolvedValue({ supported: true });
    rememberPlays(part(1), false);
    expect(await likelyPlays(part(1))).toBe(false);
    rememberPlays(part(1), true);
    expect(await likelyPlays(part(1))).toBe(true);
    expect(whyNot(part(1, { width: 1920, vcodec: 'mpeg4' }))).toContain('old video format');
    expect(whyNot(part(1, { width: 1920 }))).toContain('doesn’t know');
  });

  it('makes links for VLC on every kind of phone', () => {
    const p = watchPart(0);
    const android = vlcLink(p, 'Android');
    expect(android).toMatch(
      /^intent:\/\/localhost.*\.mp4\?e=1&s=x#Intent;.*package=org\.videolan\.vlc/,
    );
    expect(android).not.toContain('type='); // VLC would show the previous video again
    expect(vlcLink(p, 'iPhone')).toMatch(/^vlc-x-callback:.*url=http%3A%2F%2F/);
    expect(vlcLink(p, 'Windows')).toMatch(/^vlc:\/\/http:/);
  });
});
