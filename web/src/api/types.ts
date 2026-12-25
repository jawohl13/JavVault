/** The API contract, taken straight from the server so the two can't drift apart. */
import type { LibraryCounts } from '../../../server/src/db/library-repo.js';
import type { FolderType } from '../../../server/src/fs/config.js';
import type { JobState } from '../../../server/src/server/jobs.js';
import type { ScraperState } from '../../../server/src/server/scraper.js';
import type { SubtitleStatus } from '../../../server/src/server/subtitle-queue.js';

export type {
  DuplicateCopy,
  Duplicates,
  DuplicateTitle,
  SameSizeFile,
  UnlistedVideo,
} from '../../../server/src/db/extras-repo.js';
export type {
  FrameRef,
  LibraryCounts,
  PartDetail,
  PersonRef,
  TitleCard,
  TitleDetail,
} from '../../../server/src/db/library-repo.js';
export type {
  IdCandidate,
  IdentityInfo,
  QueuePart,
  QueueState,
  QueueTitle,
  ReviewReason,
} from '../../../server/src/db/review-repo.js';
export type { FolderType } from '../../../server/src/fs/config.js';
export type { MoveCheck } from '../../../server/src/fs/data-move.js';
export type { FolderCheck, FolderList } from '../../../server/src/fs/folders.js';
export type { FolderInfo, KnownPlayer, SettingsInfo } from '../../../server/src/fs/settings.js';
export type { HelperStatus } from '../../../server/src/scrape/helper.js';
export type { LookupHit } from '../../../server/src/scrape/lookup.js';
export type {
  CloudInfo,
  CloudService,
  SubtitlePrograms,
  TranslatorTest,
} from '../../../server/src/server/app.js';
export type {
  HeadsetFailures,
  HeadsetSeen,
  HeadsetState,
} from '../../../server/src/server/headset.js';
export type { FolderOption, HeadsetFolders } from '../../../server/src/server/headset-folders.js';
export type { Cue } from '../../../server/src/server/media.js';
export type {
  SessionInfo,
  SignInCode,
  SignInProblem,
  WatchPart,
} from '../../../server/src/server/remote.js';
export type { MoveState } from '../../../server/src/server/runtime.js';
export type { SetupDataCheck, SetupState } from '../../../server/src/server/startup.js';
export type {
  SubtitleItem,
  SubtitleList,
  SubtitleWork,
} from '../../../server/src/server/subtitle-queue.js';
export type { JobState, ScraperState, SubtitleStatus };

export interface Status {
  revision: string;
  counts: LibraryCounts;
  job: JobState;
  /** Single titles waiting for their details. */
  scraper: ScraperState;
  /** Titles that need a decision in Review. */
  review: number;
  folders: { path: string; type: FolderType }[];
  dataDir: string;
  /** Making English subtitles; null where that isn't possible. */
  subtitles: SubtitleStatus | null;
}

export interface PlayResult {
  player: string;
  startApplied: boolean;
  /** Set when the server can't start a player: a file for the browser to open in one. */
  playlist?: string;
}

export interface IdentityResult {
  id: string;
  undo: string;
  getDetails: boolean;
}
