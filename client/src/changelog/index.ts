import changelog from './pt-BR.json';

export type Release = {
  version: string;
  /** Written for the end user: what changed, in plain language, one change per item. */
  items: string[];
};

/** The notes' language, for their `lang` attribute and for telling a user of another
 * interface language that the notes are not in theirs. Written in pt-BR only, by decision. */
export const changelogLang: string = changelog.lang;

/**
 * What's new, newest release first. Shipped in the bundle, so the list always matches
 * the running image. Add the next release at the top when bumping the app version.
 * The same list reaches every tenant, so an item must be true wherever it is read: when
 * it depends on a tenant's setup, it names the condition ("nas organizações em que…",
 * or a tool only some have); a model only one tenant serves goes to that tenant instead.
 */
export const releases: Release[] = changelog.releases;
