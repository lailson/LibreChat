/** A direct audio attachment must be representable before the upload is persisted. */
export class UnsupportedProviderAudioError extends Error {
  readonly userErrorStatusCode = 415;

  constructor() {
    super('com_error_files_provider_audio_format');
    this.name = 'UnsupportedProviderAudioError';
  }
}

/**
 * The upload names, or resolves to, a destination that cannot hold this file. It is the
 * user's choice that is wrong, not the server, so the routes answer 400 with this
 * message instead of the generic 500. The message is a localization key the client
 * translates. `mimeType`, already matched against the endpoint allowlist by `filterFile`,
 * only goes to the log, which is where the key alone would not say which file it was.
 */
export class UploadDestinationError extends Error {
  readonly userErrorStatusCode: 400 | 403 = 400;

  constructor(
    message: string,
    readonly mimeType?: string,
  ) {
    super(message);
    this.name = 'UploadDestinationError';
  }
}

/**
 * The destination is one the user may not use: the tool it needs (code execution, File
 * Search, OCR) is not granted to their role or is turned off. Answered as 403, like
 * `ChatFileSearchDisabledError`; it is still a destination refusal for logging.
 */
export class UploadPermissionError extends UploadDestinationError {
  override readonly userErrorStatusCode = 403;

  constructor(message: string, mimeType?: string) {
    super(message, mimeType);
    this.name = 'UploadPermissionError';
  }
}
