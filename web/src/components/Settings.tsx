import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useLocation } from 'react-router';
import { api } from '../api/client';
import { useAction, useStatus } from '../lib/hooks';
import { SORTS, sortMenu } from '../lib/library';
import { type Density, usePrefs } from '../lib/store';
import { Choice } from './Choice';
import { DataFolder } from './DataFolder';
import { DetailsSettings } from './DetailsSettings';
import { Folders } from './Folders';
import { OtherDevices } from './OtherDevices';
import { PlayerSettings, type Save } from './PlayerSettings';
import { type IndexGroup, SectionIndex } from './SectionIndex';
import { More, Section, Setting, SwitchSetting } from './SettingsParts';
import { SortOrder } from './SortOrder';
import { Subtitles } from './Subtitles';
import { ThemePicker } from './ThemePicker';

/** Kept in this browser, so these are there before the server has answered. */
function Appearance() {
  const prefs = usePrefs();
  const [first] = sortMenu(prefs.sortOrder);
  return (
    <>
      <div className="setting">
        <ThemePicker name="theme" />
      </div>
      <Setting label="Cover size">
        <Choice<Density>
          legend="Cover size"
          hideLegend
          value={prefs.density}
          options={[
            { value: 's', label: 'Small' },
            { value: 'm', label: 'Medium' },
            { value: 'l', label: 'Large' },
          ]}
          onChange={(density) => prefs.set({ density })}
        />
      </Setting>
      <SwitchSetting
        label="Show preview pictures when the pointer rests on a cover"
        checked={prefs.hoverPreview}
        onChange={(hoverPreview) => prefs.set({ hoverPreview })}
      />
      <More summary={`Sort menu: opens with ${first ? SORTS[first] : ''}`}>
        <SortOrder />
      </More>
    </>
  );
}

/** What can be changed: an index, and a card for each subject. */
export function Settings({ onKeys }: { onKeys: () => void }) {
  const { data: s, error } = useQuery({ queryKey: ['settings'], queryFn: api.settings });
  const { data: status, isPending: asking } = useStatus();
  const { data: devices } = useQuery({ queryKey: ['headset'], queryFn: api.headset });
  const client = useQueryClient();
  const act = useAction();
  const prefs = usePrefs();
  const { hash, key } = useLocation();
  // /settings#headset, also when that link is followed again.
  const loaded = !!s && !asking;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` is another click on the same link
  useEffect(() => {
    const section = loaded && hash ? document.getElementById(hash.slice(1)) : null;
    section?.scrollIntoView?.();
    section?.querySelector('h2')?.focus({ preventScroll: true });
  }, [loaded, hash, key]);
  const save: Save = async (patch) => {
    let saved = false;
    await act(async () => {
      client.setQueryData(['settings'], await api.saveSettings(patch));
      saved = true;
      void client.invalidateQueries({ queryKey: ['status'] });
      return 'Saved';
    });
    return saved;
  };
  const subtitles = status?.subtitles;

  const groups: IndexGroup[] = [
    {
      name: 'Library',
      links: s
        ? [
            { id: 'folders', title: 'Library folders' },
            { id: 'details', title: 'Details and pictures' },
          ]
        : [],
    },
    {
      name: 'Watching',
      links: s
        ? [
            { id: 'player', title: 'Player' },
            ...(subtitles
              ? [{ id: 'subtitles', title: 'English subtitles', on: subtitles.enabled }]
              : []),
            {
              id: 'headset',
              title: 'Watch on other devices',
              on: !!(devices?.enabled || devices?.phones),
            },
          ]
        : [],
    },
    {
      name: 'JavVault',
      links: [
        { id: 'appearance', title: 'Appearance' },
        { id: 'keyboard', title: 'Keyboard' },
        { id: 'data', title: 'JavVault’s own data' },
      ],
    },
  ];

  return (
    <main className="relative min-w-0 flex-1 scroll-pt-16 overflow-y-auto px-4 pb-24 sm:px-6 min-[1100px]:scroll-pt-6">
      <title>Settings</title>
      <header className="pt-5 pb-3">
        <h1 className="m-0 font-display text-2xl font-extrabold">Settings</h1>
        <p className="mt-1 mb-0 text-sm text-text-muted">
          Changes are saved right away. What you type has its own Save button.
        </p>
        {error && <p className="mb-0 text-danger">{error.message}</p>}
      </header>
      <div className="settings-layout">
        <SectionIndex groups={groups.filter((g) => g.links.length > 0)} />
        <div className="min-w-0 pt-5 min-[1100px]:pt-0">
          {s && (
            <>
              <Section
                id="folders"
                title="Library folders"
                intro="JavVault only reads these folders. The one exception: English subtitles, where you allow them."
              >
                <Folders s={s} />
              </Section>
              <Section
                id="details"
                title="Details and pictures"
                intro="JavVault looks up titles, names and covers online by itself."
              >
                <DetailsSettings s={s} save={save} />
              </Section>
              <Section id="player" title="Player" intro="What opens when you choose Play.">
                <PlayerSettings s={s} save={save} />
              </Section>
              {subtitles && (
                <Section
                  id="subtitles"
                  title="English subtitles"
                  intro="Listens to a Japanese video and writes English subtitles, all on this PC. Expect mistakes."
                >
                  <Subtitles s={s} />
                </Section>
              )}
              <Section
                id="headset"
                title="Watch on other devices"
                intro="Over your home Wi-Fi. Other devices can look and play. They can’t change anything."
              >
                <OtherDevices />
              </Section>
            </>
          )}
          <Section id="appearance" title="Appearance" intro="How JavVault looks in this browser.">
            <Appearance />
          </Section>
          <Section id="keyboard" title="Keyboard" intro="For finding your way without the mouse.">
            <SwitchSetting
              label="Single-key shortcuts"
              help="Like P to play and / to search."
              checked={prefs.shortcuts}
              onChange={(shortcuts) => prefs.set({ shortcuts })}
            />
            <div className="setting">
              <button type="button" className="btn justify-self-start" onClick={onKeys}>
                Show all shortcuts
              </button>
            </div>
          </Section>
          <Section
            id="data"
            title="JavVault’s own data"
            intro="Covers, previews, details and your own changes."
          >
            <DataFolder dataDir={s?.dataDir} />
          </Section>
        </div>
      </div>
    </main>
  );
}
