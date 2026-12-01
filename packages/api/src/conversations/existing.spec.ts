import type { NextFunction, Request, Response } from 'express';
import { requireExistingConversation } from './existing';

const run = (req: Partial<Request> & { resolvedConversation?: unknown }) => {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  const next = jest.fn();
  requireExistingConversation(
    req as Request,
    res as unknown as Response,
    next as unknown as NextFunction,
  );
  return { res, next };
};

describe('requireExistingConversation', () => {
  it('answers 404 when the conversation resolved to nothing', () => {
    const { res, next } = run({ resolvedConversation: null });
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ error: 'Conversation not found' });
    expect(next).not.toHaveBeenCalled();
  });

  it('continues with a resolved conversation', () => {
    const { res, next } = run({ resolvedConversation: { conversationId: 'c1' } });
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('continues when access came from the cache and nothing was resolved', () => {
    const { next } = run({});
    expect(next).toHaveBeenCalledTimes(1);
  });
});
