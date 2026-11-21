import { logger } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types/http';

/**
 * TASK-346 — admin management of the marketplace's tabs (the Loja de
 * Agentes). All request shaping and validation lives here; the route only
 * wires auth and these handlers (the balanceAdjustments mould). Errors carry
 * a STABLE code the client localizes (`com_agents_tabs_err_<code>`); the
 * message is English debug text, never UI copy.
 */
export type MarketplaceTabErrorCode =
  | 'TAB_NAME_REQUIRED'
  | 'TAB_VALUE_INVALID'
  | 'TAB_RESERVED'
  | 'TAB_EXISTS'
  | 'TAB_NOT_FOUND'
  | 'TAB_BUILTIN'
  | 'TAB_HAS_AGENTS'
  | 'INVALID_REQUEST'
  | 'INTERNAL';

const ERROR_STATUS: Record<MarketplaceTabErrorCode, number> = {
  TAB_NAME_REQUIRED: 400,
  TAB_VALUE_INVALID: 400,
  TAB_RESERVED: 409,
  TAB_EXISTS: 409,
  TAB_NOT_FOUND: 404,
  TAB_BUILTIN: 403,
  TAB_HAS_AGENTS: 409,
  INVALID_REQUEST: 400,
  INTERNAL: 500,
};

const ERROR_MESSAGE: Record<MarketplaceTabErrorCode, string> = {
  TAB_NAME_REQUIRED: 'A tab name of 1-60 characters is required',
  TAB_VALUE_INVALID: 'Tab value must be 1-59 chars of lowercase letters, digits and hyphens',
  TAB_RESERVED: 'This value is reserved by the Loja',
  TAB_EXISTS: 'A tab with this value already exists',
  TAB_NOT_FOUND: 'Tab not found',
  TAB_BUILTIN: 'Built-in tabs are managed by the platform',
  TAB_HAS_AGENTS: 'This tab still groups agents — move them to another tab first',
  INVALID_REQUEST: 'The request failed validation',
  INTERNAL: 'Unexpected server error — see the logs',
};

/** The Loja's virtual tabs: filtered views, never creatable. */
const RESERVED_VALUES = new Set(['all', 'promoted']);
const VALUE_RE = /^[a-z0-9][a-z0-9-]{0,58}$/;
const LABEL_MAX = 60;
const DESCRIPTION_MAX = 280;
/** Mongo's E11000 on the unique {value, tenantId} index: a concurrent create. */
const DUPLICATE_KEY_ERROR = 11000;

export interface MarketplaceTabsDeps {
  findCategoryByValue: (value: string) => Promise<{ value: string; custom?: boolean } | null>;
  getAllCategories: () => Promise<Array<{ order?: number }>>;
  createCategory: (data: Record<string, unknown>) => Promise<unknown>;
  updateCategory: (
    value: string,
    update: Record<string, unknown>,
  ) => Promise<Record<string, unknown> | null>;
  deleteCategory: (value: string) => Promise<boolean>;
  countAgentsByCategory: (value: string) => Promise<number>;
  reassignOrphanAgents: (fromValue: string, toValue: string) => Promise<number>;
}

/** Slugify a label into a tab value: lowercase, no diacritics, [a-z0-9-]. */
export function slugifyTabValue(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export interface MarketplaceTabHandlers {
  createTab: (req: ServerRequest, res: Response) => Promise<Response>;
  updateTab: (req: ServerRequest, res: Response) => Promise<Response>;
  deleteTab: (req: ServerRequest, res: Response) => Promise<Response>;
}

export function createMarketplaceTabHandlers(db: MarketplaceTabsDeps): MarketplaceTabHandlers {
  const fail = (res: Response, code: MarketplaceTabErrorCode) =>
    res.status(ERROR_STATUS[code]).json({ code, message: ERROR_MESSAGE[code] });

  /** POST /agents/categories — admin creates a tab (label required; value
   * defaults to its slug and must not collide with an existing or reserved
   * one). A concurrent duplicate lands on the unique index: same 409. */
  const createTab = async (req: ServerRequest, res: Response) => {
    try {
      const body = (req.body ?? {}) as { label?: unknown; description?: unknown; value?: unknown };
      if (
        typeof body.label !== 'string' ||
        !body.label.trim() ||
        body.label.trim().length > LABEL_MAX
      ) {
        return fail(res, 'TAB_NAME_REQUIRED');
      }
      const value: string =
        typeof body.value === 'string' && body.value.trim()
          ? body.value.trim().toLowerCase()
          : slugifyTabValue(body.label);
      if (!VALUE_RE.test(value)) {
        return fail(res, 'TAB_VALUE_INVALID');
      }
      if (RESERVED_VALUES.has(value)) {
        return fail(res, 'TAB_RESERVED');
      }
      const existing = await db.findCategoryByValue(value);
      if (existing) {
        return fail(res, 'TAB_EXISTS');
      }
      const categories = await db.getAllCategories();
      const order = categories.reduce((max, c) => Math.max(max, Number(c.order) || 0), -1) + 1;
      if (
        typeof body.description === 'string' &&
        body.description.trim().length > DESCRIPTION_MAX
      ) {
        return fail(res, 'INVALID_REQUEST');
      }
      const description = typeof body.description === 'string' ? body.description.trim() : '';
      const category = await db.createCategory({
        value,
        label: body.label.trim(),
        description,
        order,
        isActive: true,
        custom: true,
      });
      return res.status(201).json(category);
    } catch (error) {
      if ((error as { code?: number }).code === DUPLICATE_KEY_ERROR) {
        return fail(res, 'TAB_EXISTS');
      }
      logger.error('[marketplaceTabs] create failed', error);
      return fail(res, 'INTERNAL');
    }
  };

  /** PATCH /agents/categories/:value — admin edits a custom tab's
   * name/description. Built-in tabs carry i18n keys and a seeded order the
   * platform owns. */
  const updateTab = async (req: ServerRequest, res: Response) => {
    try {
      const value = String(req.params?.value ?? '').toLowerCase();
      const category = await db.findCategoryByValue(value);
      if (!category) {
        return fail(res, 'TAB_NOT_FOUND');
      }
      if (!category.custom) {
        return fail(res, 'TAB_BUILTIN');
      }
      const body = (req.body ?? {}) as { label?: unknown; description?: unknown };
      const update: { label?: string; description?: string } = {};
      if (body.label !== undefined) {
        if (
          typeof body.label !== 'string' ||
          !body.label.trim() ||
          body.label.trim().length > LABEL_MAX
        ) {
          return fail(res, 'TAB_NAME_REQUIRED');
        }
        update.label = body.label.trim();
      }
      if (body.description !== undefined) {
        if (
          typeof body.description !== 'string' ||
          body.description.trim().length > DESCRIPTION_MAX
        ) {
          return fail(res, 'INVALID_REQUEST');
        }
        update.description = body.description.trim();
      }
      const updated = await db.updateCategory(value, update);
      if (!updated) {
        return fail(res, 'TAB_NOT_FOUND');
      }
      return res.status(200).json(updated);
    } catch (error) {
      logger.error('[marketplaceTabs] update failed', error);
      return fail(res, 'INTERNAL');
    }
  };

  /** DELETE /agents/categories/:value — admin removes a custom tab. One that
   * still groups agents is refused: they would fall out of every tab with no
   * trace of where they went. */
  const deleteTab = async (req: ServerRequest, res: Response) => {
    try {
      const value = String(req.params?.value ?? '').toLowerCase();
      const category = await db.findCategoryByValue(value);
      if (!category) {
        return fail(res, 'TAB_NOT_FOUND');
      }
      if (!category.custom) {
        return fail(res, 'TAB_BUILTIN');
      }
      const count = await db.countAgentsByCategory(value);
      if (count > 0) {
        return fail(res, 'TAB_HAS_AGENTS');
      }
      const deleted = await db.deleteCategory(value);
      if (!deleted) {
        return fail(res, 'TAB_NOT_FOUND');
      }
      // Race closer: an agent can land on the tab between the count and
      // the delete (no transaction here). Instead of an orphan, it moves
      // to 'general' — audited, and no agent ends up outside every tab.
      const after = await db.countAgentsByCategory(value);
      if (after > 0) {
        const moved = await db.reassignOrphanAgents(value, 'general');
        logger.warn(
          `[marketplaceTabs] tab '${value}' deleted in a race with ${moved} agent(s); moved to 'general'`,
        );
      }
      return res.status(200).json({ code: 'TAB_DELETED', message: 'Tab deleted' });
    } catch (error) {
      logger.error('[marketplaceTabs] delete failed', error);
      return fail(res, 'INTERNAL');
    }
  };

  return { createTab, updateTab, deleteTab };
}
