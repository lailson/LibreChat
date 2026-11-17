import * as endpoints from './api-endpoints';

describe('share offer endpoints', () => {
  it('pages the inbox with an encoded cursor', () => {
    expect(endpoints.shareOfferInbox()).toBe('/api/shareOffers/inbox');
    expect(endpoints.shareOfferInbox('2030-01-01T00:00:00.000Z_abc')).toBe(
      '/api/shareOffers/inbox?cursor=2030-01-01T00%3A00%3A00.000Z_abc',
    );
  });

  it('encodes the offer id in decision and revoke urls', () => {
    expect(endpoints.shareOfferDecision('a/b', 'accept')).toBe('/api/shareOffers/a%2Fb/accept');
    expect(endpoints.shareOffer('abc')).toBe('/api/shareOffers/abc');
  });
});
