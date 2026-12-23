/**
 * How a video is meant to be shown in a headset, guessed from its file name and picture size.
 * The usual names (_180_LR, _360_TB, MKX200, FISHEYE190 …) win; otherwise a 2:1 picture is
 * side-by-side 180°, a square one top-and-bottom 180°, and anything else a flat video.
 */
export interface VrFormat {
  projection: 'equirectangular' | 'equirectangular360' | 'fisheye' | 'perspective';
  stereo: 'sbs' | 'tb' | 'mono';
  /** Field of view in degrees. */
  fov: number;
  lens: 'Linear' | 'MKX200' | 'MKX220' | 'VRCA220';
}

const word = (name: string, re: string) =>
  new RegExp(`(^|[^a-z0-9])(${re})([^a-z0-9]|$)`, 'i').test(name);

/** Without the extension and the DVD ID: the 360 in KAVR-360 is a number, not a format. */
const bareName = (name: string) =>
  name
    .replace(/\.[^.]+$/, '')
    .replace(/(^|[^a-z0-9])[a-z0-9]*[a-z][a-z0-9]*-\d{2,6}(?![0-9])/gi, '$1');

/** Does the file name say it is VR? */
export const hasVrTag = (name: string): boolean =>
  word(
    bareName(name),
    'vr|180|360|sbs|lr|3dh|tb|3dv|180x180|f180|mkx200|mkx220|vrca220|rf52|fisheye|fisheye190',
  );

export function vrFormat(name: string, width: number | null, height: number | null): VrFormat {
  const n = bareName(name);
  const ratio = width && height ? width / height : 2;
  const tb = word(n, 'tb|ou|3dv|over_?under|top_?bottom');
  const sbs = word(n, 'sbs|lr|3dh|side_?by_?side');
  const mono = word(n, 'mono|2d|flat');
  const stereo: VrFormat['stereo'] = tb
    ? 'tb'
    : sbs
      ? 'sbs'
      : mono
        ? 'mono'
        : ratio > 0.9 && ratio < 1.1
          ? 'tb'
          : 'sbs';

  if (word(n, 'mkx200')) return { projection: 'fisheye', stereo, fov: 200, lens: 'MKX200' };
  if (word(n, 'mkx220')) return { projection: 'fisheye', stereo, fov: 220, lens: 'MKX220' };
  if (word(n, 'vrca220')) return { projection: 'fisheye', stereo, fov: 220, lens: 'VRCA220' };
  if (word(n, 'rf52|fisheye190'))
    return { projection: 'fisheye', stereo, fov: 190, lens: 'Linear' };
  if (word(n, 'fisheye|f180')) return { projection: 'fisheye', stereo, fov: 180, lens: 'Linear' };
  if (word(n, '360')) return { projection: 'equirectangular360', stereo, fov: 360, lens: 'Linear' };
  const vr = tb || sbs || word(n, '180|vr|3d') || ratio >= 1.9 || (ratio > 0.9 && ratio < 1.1);
  if (!vr) return { projection: 'perspective', stereo: 'mono', fov: 90, lens: 'Linear' };
  return { projection: 'equirectangular', stereo, fov: 180, lens: 'Linear' };
}

/** DeoVR's names for the same thing. */
export function deoFormat(f: VrFormat): { screenType: string; stereoMode: string } {
  const stereoMode = f.stereo === 'mono' ? 'off' : f.stereo;
  if (f.projection === 'perspective') return { screenType: 'flat', stereoMode: 'off' };
  if (f.projection === 'equirectangular360') return { screenType: 'sphere', stereoMode };
  if (f.projection === 'fisheye') {
    const screenType =
      f.lens === 'MKX200'
        ? 'mkx200'
        : f.lens !== 'Linear'
          ? f.lens.toLowerCase()
          : f.fov === 190
            ? 'rf52'
            : 'fisheye';
    return { screenType, stereoMode };
  }
  return { screenType: 'dome', stereoMode };
}

const TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.wmv': 'video/x-ms-wmv',
  '.avi': 'video/x-msvideo',
};

export const videoType = (name: string): string =>
  TYPES[/\.[^.]+$/.exec(name.toLowerCase())?.[0] ?? ''] ?? 'application/octet-stream';
