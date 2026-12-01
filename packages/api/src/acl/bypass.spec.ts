import { Types } from 'mongoose';
import { byObjectId, bypassTargetExists } from './bypass';

describe('bypassTargetExists', () => {
  it('lets the bypass stand when there is no resolver', async () => {
    await expect(bypassTargetExists(null, 'x')).resolves.toBe(true);
    await expect(bypassTargetExists(undefined, 'x')).resolves.toBe(true);
  });

  it('is true when the resolver finds the target', async () => {
    await expect(bypassTargetExists(async () => ({ _id: 'x' }), 'x')).resolves.toBe(true);
  });

  it.each([null, undefined])('is false when the resolver returns %p', async (found) => {
    await expect(bypassTargetExists(async () => found, 'x')).resolves.toBe(false);
  });

  it('lets a resolver failure propagate instead of reading it as absence', async () => {
    const failing = async () => {
      throw new Error('db down');
    };
    await expect(bypassTargetExists(failing, 'x')).rejects.toThrow('db down');
  });
});

describe('byObjectId', () => {
  it('looks a valid ObjectId up by _id', async () => {
    const id = new Types.ObjectId().toString();
    const find = jest.fn().mockResolvedValue({ _id: id });
    await expect(byObjectId(find)(id)).resolves.toEqual({ _id: id });
    expect(find).toHaveBeenCalledWith({ _id: id });
  });

  it('treats a malformed ID as absent without querying', async () => {
    const find = jest.fn();
    await expect(byObjectId(find)('not-an-id')).resolves.toBeNull();
    expect(find).not.toHaveBeenCalled();
  });
});
