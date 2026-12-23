import type { AppConfig, LibraryFolder } from '../fs/config.js';
import { ProgramStore, programsDir } from '../fs/program-store.js';
import { missingPackages, runHidden, unpack } from '../media/run-hidden.js';
import { DEFAULT_FLARESOLVERR_URL, FlareSolverr } from '../scrape/flaresolverr.js';
import { FlareHelper, type HelperStatus } from '../scrape/helper.js';

export const createHelper = (
  url: () => string,
  folders: () => readonly LibraryFolder[],
  onChange: (s: HelperStatus) => void,
): FlareHelper =>
  new FlareHelper({
    url,
    ping: () => new FlareSolverr(url()).ping(),
    store: () => new ProgramStore(programsDir(), folders(), unpack),
    run: runHidden,
    missing: missingPackages,
    onChange,
  });

/** For the command-line tools: started when needed, and ended with the tool. */
export function ownFlareSolverr(cfg: AppConfig): FlareSolverr {
  const url = cfg.flaresolverrUrl ?? DEFAULT_FLARESOLVERR_URL;
  const helper = createHelper(
    () => url,
    () => cfg.folders,
    (s) => console.log(`  ${s.message}`),
  );
  return new FlareSolverr(url, undefined, undefined, helper);
}
