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
 * message instead of the generic 500. The message names only the MIME type, which
 * `filterFile` has already matched against the endpoint allowlist, and the destination.
 */
export class UploadDestinationError extends Error {
  readonly userErrorStatusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = 'UploadDestinationError';
  }
}
