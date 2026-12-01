import type { NextFunction, Request, Response } from 'express';
import { isMemoryEditBody, skipToggleForMemoryEdit } from './preferences';

describe('isMemoryEditBody', () => {
  it.each([
    [{ value: 'x' }, true],
    [{ key: 'preferences', value: 'x' }, true],
    [{ memories: false }, false],
    [{ memories: true, value: 'x' }, false],
    [{}, false],
    [undefined, false],
    [null, false],
    ['value', false],
  ])('classifies %p as edit=%p', (body, expected) => {
    expect(isMemoryEditBody(body)).toBe(expected);
  });
});

describe('skipToggleForMemoryEdit', () => {
  const run = (body: unknown) => {
    const next = jest.fn() as unknown as NextFunction;
    skipToggleForMemoryEdit({ body } as Request, {} as Response, next);
    return next as unknown as jest.Mock;
  };

  it('skips the toggle route for a memory edit body', () => {
    expect(run({ value: 'x' })).toHaveBeenCalledWith('route');
  });

  it('continues into the toggle for a toggle body', () => {
    const next = run({ memories: true });
    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith();
  });
});
