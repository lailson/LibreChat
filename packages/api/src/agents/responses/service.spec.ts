import type { Response as ServerResponse } from 'express';
import { sendResponsesErrorResponse } from './service';

function makeResponse() {
  const json = jest.fn();
  const res = { status: jest.fn(() => ({ json })) } as unknown as ServerResponse;
  return { res, json };
}

describe('sendResponsesErrorResponse', () => {
  it('sends typed details beside the readable message', () => {
    const { res, json } = makeResponse();

    sendResponsesErrorResponse(res, 413, 'Readable cause.', 'invalid_request', 'CODE', {
      type: 'attachment_policy_unsupported',
    });

    expect(res.status).toHaveBeenCalledWith(413);
    expect(json).toHaveBeenCalledWith({
      error: {
        type: 'invalid_request',
        message: 'Readable cause.',
        code: 'CODE',
        param: null,
        details: { type: 'attachment_policy_unsupported' },
      },
    });
  });

  it('keeps the envelope unchanged without details', () => {
    const { res, json } = makeResponse();

    sendResponsesErrorResponse(res, 500, 'Failure.', 'server_error');

    expect(json).toHaveBeenCalledWith({
      error: { type: 'server_error', message: 'Failure.', code: null, param: null },
    });
  });
});
