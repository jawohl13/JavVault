/** Nothing is wrong with this video: every video has to wait until this is solved. */
export class WaitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WaitError';
  }
}

/** WhisperJAV or the translator broke down. With several videos in a row, it isn't the video. */
export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolError';
  }
}
