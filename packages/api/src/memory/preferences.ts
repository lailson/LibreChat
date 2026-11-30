import type { NextFunction, Request, Response } from 'express';

/**
 * `PATCH /memories/preferences` is both the "Use memory" toggle and the edit route of a memory
 * whose key is `preferences` (a valid key, matched by `PATCH /memories/:key`). The toggle is
 * registered first, so without this guard editing that memory hits the toggle and fails with 400.
 *
 * The toggle's body is `{ memories: boolean }`; a memory edit always carries `value`. A body that
 * has `value` and no `memories` skips the toggle route (and its OPT_OUT check) and lets Express
 * continue to `/:key`, which applies the UPDATE permission check of its own.
 */
export function isMemoryEditBody(body: unknown): boolean {
  if (body == null || typeof body !== 'object') {
    return false;
  }
  return 'value' in body && !('memories' in body);
}

export function skipToggleForMemoryEdit(req: Request, _res: Response, next: NextFunction): void {
  if (isMemoryEditBody(req.body)) {
    return next('route');
  }
  next();
}
