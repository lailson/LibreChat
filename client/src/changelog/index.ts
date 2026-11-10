import changelog from './pt-BR.json';

export type Release = {
  version: string;
  /** Written for the end user: what changed, in plain language, one change per item. */
  items: string[];
};

/**
 * What's new, newest release first. Shipped in the bundle, so the list always matches
 * the running image. Add the next release at the top when bumping the app version.
 */
export const changelogLang: string = changelog.lang;
export const releases: Release[] = changelog.releases;
