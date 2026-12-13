import { BadRequestException } from '@nestjs/common';
import { cleanBannerInput, safeBannerUrl } from './banner-input';

describe('banner input', () => {
  const ok = {
    title: ' New ',
    message: 'Try the calculator',
    ctaLabel: 'Open',
    ctaUrl: '/classroom',
  };

  it('trims and accepts a valid banner', () => {
    expect(cleanBannerInput(ok, true)).toMatchObject({
      title: 'New',
      message: 'Try the calculator',
      ctaUrl: '/classroom',
    });
  });
  it('requires a title and a message on create', () => {
    expect(() => cleanBannerInput({ message: 'x' }, true)).toThrow(
      BadRequestException,
    );
    expect(() => cleanBannerInput({ title: 'x' }, true)).toThrow(
      BadRequestException,
    );
  });
  it('only checks supplied fields on update', () => {
    expect(cleanBannerInput({ active: false }, false)).toEqual({
      active: false,
    });
  });
  it('refuses unsafe links', () => {
    for (const u of [
      'javascript:alert(1)',
      '//evil.com',
      'http://example.com',
      'data:text/html,x',
      'https://u:p@example.com',
    ]) {
      expect(safeBannerUrl(u)).toBe(false);
    }
    for (const u of [
      '/classroom',
      '/premium?x=1',
      'https://unilib.com.ng/premium',
    ])
      expect(safeBannerUrl(u)).toBe(true);
  });
  it('needs the label and the link together', () => {
    expect(() =>
      cleanBannerInput({ ...ok, ctaLabel: undefined }, true),
    ).toThrow(BadRequestException);
    expect(() => cleanBannerInput({ ...ok, ctaUrl: undefined }, true)).toThrow(
      BadRequestException,
    );
  });
  it('rejects a bad audience, long text and a reversed date range', () => {
    expect(() =>
      cleanBannerInput({ ...ok, audience: 'EVERYONE' }, true),
    ).toThrow(BadRequestException);
    expect(() =>
      cleanBannerInput({ ...ok, message: 'x'.repeat(401) }, true),
    ).toThrow(BadRequestException);
    expect(() =>
      cleanBannerInput(
        { ...ok, startsAt: '2026-12-20', endsAt: '2026-12-10' },
        true,
      ),
    ).toThrow(BadRequestException);
  });
});
