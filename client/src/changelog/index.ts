import changelog from './pt-BR.json';

/** Written for the end user: what changed, in plain language, one change per item. */
export type Release = {
  version: string;
  /** A new capability or a deliberate change in how something works. */
  novidades: string[];
  /** Something that was wrong and works again (or now works as it always should have). */
  correcoes: string[];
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
 * Nothing financial goes here: no price, charge, rate, balance, credit, amount in US$ or R$,
 * or a 402 for an exhausted balance. A price notice belongs in the release PR and in the
 * internal docs (labschat-admin repo); the spec in __tests__ fails on those terms.
 * Each item goes under one kind: a correção is something that was wrong and works again
 * (a submenu behind its menu, a chart shown twice, a search that came back); a novidade is
 * a new capability or a deliberate change. A kind with nothing to say stays an empty list.
 */
export const releases: Release[] = changelog.releases;
