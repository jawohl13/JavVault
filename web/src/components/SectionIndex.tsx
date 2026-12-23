import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';

export interface IndexGroup {
  name: string;
  links: { id: string; title: string; on?: boolean }[];
}

/** A section counts as the one being read once its top is this far under the top of the page. */
const LINE = 140;

/** The section on screen; at the end of the page, where the last ones can't reach the top, the last. */
function sectionAt(main: HTMLElement, ids: string[]): string | undefined {
  const top = main.getBoundingClientRect().top;
  const at = (id: string) => (document.getElementById(id)?.getBoundingClientRect().top ?? 0) - top;
  if (main.scrollTop > 0 && main.scrollTop + main.clientHeight >= main.scrollHeight - 2) {
    // Unless a link just led to another one there.
    const linked = ids.find((id) => `#${id}` === window.location.hash);
    return linked && at(linked) >= 0 ? linked : ids.at(-1);
  }
  return ids.filter((id) => at(id) < LINE).at(-1) ?? ids[0];
}

/** The way to each section of Settings: a column that stays in view, or a row on top when narrow. */
export function SectionIndex({ groups }: { groups: IndexGroup[] }) {
  const nav = useRef<HTMLElement>(null);
  const ids = groups.flatMap((g) => g.links.map((l) => l.id)).join(' ');
  const [current, setCurrent] = useState<string | undefined>(undefined);
  const { key } = useLocation();

  // At the end of the page a link has nothing to scroll, so following one (`key`) looks again too.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    const main = nav.current?.closest('main');
    if (!main) return;
    const look = () => setCurrent(sectionAt(main, ids.split(' ')));
    look();
    main.addEventListener('scroll', look, { passive: true });
    window.addEventListener('resize', look);
    return () => {
      main.removeEventListener('scroll', look);
      window.removeEventListener('resize', look);
    };
  }, [ids, key]);

  useEffect(() => {
    // Not scrollIntoView: that would move the page as well.
    const link = nav.current?.querySelector<HTMLElement>(`[href$="#${current}"]`);
    if (nav.current && link) nav.current.scrollLeft = link.offsetLeft - 48;
  }, [current]);

  return (
    <nav ref={nav} aria-label="Settings sections" className="section-index page-bar">
      {groups.map((g) => (
        // biome-ignore lint/a11y/useSemanticElements: a fieldset is for fields, these are links
        <div key={g.name} role="group" aria-label={g.name} className="section-group">
          <p className="caps m-0 mb-1 px-3 max-[1099px]:hidden" aria-hidden="true">
            {g.name}
          </p>
          {g.links.map((l) => (
            <Link
              key={l.id}
              to={`#${l.id}`}
              replace
              className="section-link"
              aria-current={current === l.id || undefined}
            >
              {l.title}
              {l.on && (
                <>
                  {' '}
                  <span className="ml-auto text-label font-normal text-text-muted">On</span>
                </>
              )}
            </Link>
          ))}
        </div>
      ))}
    </nav>
  );
}
