import { createContext, useContext } from 'react';
import { atom } from 'jotai';
import type { TAttachment } from 'librechat-data-provider';
import type { PrimitiveAtom } from 'jotai';

/** Count of mounted image cards per stored file (`mediaFileKey`). */
export type ShownMedia = ReadonlyMap<string, number>;

/** Stand-in for `shownMediaAtom` outside a message, so the atom hooks are
 *  called unconditionally. Nothing writes it: the card only registers when a
 *  message supplied its own atom. */
export const NO_SHOWN_MEDIA = atom<ShownMedia>(new Map<string, number>());

type MediaContext = {
  /**
   * The turn's attachments, addressable by the filename a markdown image
   * names them with. A model that writes `![DTI](5_dti.png)` is referring to
   * a file the run produced, not to a path the browser can fetch, so the
   * markdown renderer resolves the reference through this map.
   */
  attachmentsByName?: ReadonlyMap<string, TAttachment>;
  /**
   * Every stored file of the turn, by stored path, for markdown links. A
   * `[Download](sandbox:/mnt/data/report.pdf)` names the file its attachment
   * card offers, and the anchor downloads it the same way.
   */
  filesByPath?: ReadonlyMap<string, TAttachment>;
  /**
   * Resolves a markdown image source against the files EARLIER turns of the
   * thread produced, for a reply that embeds a chart drawn a turn before.
   */
  resolvePriorMedia?: (src: string) => TAttachment | undefined;
  /**
   * The stored files this message currently displays as image cards. Written
   * by the cards themselves while mounted, so it reflects what is on screen
   * rather than what the markdown is guessed to render; an inline reference
   * to one of them is the same chart a second time and is not drawn.
   */
  shownMediaAtom?: PrimitiveAtom<ShownMedia>;
};

export const MediaContext = createContext<MediaContext>({});
export const useMediaContext = () => useContext(MediaContext);
