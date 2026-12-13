import { BadRequestException } from '@nestjs/common';

export const BANNER_AUDIENCES = ['ALL', 'PREMIUM', 'FREE'] as const;
export type BannerAudience = (typeof BANNER_AUDIENCES)[number];

export type BannerInput = {
  title?: unknown;
  message?: unknown;
  ctaLabel?: unknown;
  ctaUrl?: unknown;
  audience?: unknown;
  startsAt?: unknown;
  endsAt?: unknown;
  active?: unknown;
};

export type CleanBanner = {
  title?: string;
  message?: string;
  ctaLabel?: string | null;
  ctaUrl?: string | null;
  audience?: BannerAudience;
  startsAt?: Date;
  endsAt?: Date | null;
  active?: boolean;
};

function text(
  value: unknown,
  field: string,
  max: number,
  required: boolean,
): string | undefined {
  if (value === undefined) {
    if (required) throw new BadRequestException(`${field} is required.`);
    return undefined;
  }
  const v = typeof value === 'string' ? value.trim() : '';
  if (!v) {
    if (required) throw new BadRequestException(`${field} is required.`);
    return undefined;
  }
  if (v.length > max)
    throw new BadRequestException(
      `${field} must be at most ${max} characters.`,
    );
  return v;
}

/** A link must stay inside the app ("/classroom") or be a normal https address. Anything else is refused. */
export function safeBannerUrl(value: string): boolean {
  if (/^\/(?!\/)[^\s]*$/.test(value)) return true;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !u.username && !u.password;
  } catch {
    return false;
  }
}

function date(value: unknown, field: string): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const d = new Date(String(value));
  if (Number.isNaN(d.getTime()))
    throw new BadRequestException(`${field} is not a valid date.`);
  return d;
}

/** Validates admin input. With create=true the title and message are required; otherwise only supplied fields are checked. */
export function cleanBannerInput(
  input: BannerInput,
  create: boolean,
): CleanBanner {
  const out: CleanBanner = {};
  const title = text(input.title, 'Title', 120, create);
  if (title !== undefined) out.title = title;
  const message = text(input.message, 'Message', 400, create);
  if (message !== undefined) out.message = message;

  if (input.ctaLabel !== undefined || input.ctaUrl !== undefined || create) {
    const label = text(input.ctaLabel, 'Button label', 40, false);
    const url = text(input.ctaUrl, 'Button link', 300, false);
    if (url && !safeBannerUrl(url))
      throw new BadRequestException(
        'The button link must start with / or https://.',
      );
    if (url && !label)
      throw new BadRequestException('Add a button label for the link.');
    if (label && !url)
      throw new BadRequestException('Add a link for the button.');
    out.ctaLabel = label ?? null;
    out.ctaUrl = url ?? null;
  }

  if (input.audience !== undefined) {
    if (!BANNER_AUDIENCES.includes(input.audience as BannerAudience))
      throw new BadRequestException('Audience must be ALL, PREMIUM or FREE.');
    out.audience = input.audience as BannerAudience;
  }
  const startsAt = date(input.startsAt, 'Start date');
  if (startsAt) out.startsAt = startsAt;
  const endsAt = date(input.endsAt, 'End date');
  if (endsAt !== undefined) out.endsAt = endsAt;
  if (out.startsAt && out.endsAt && out.endsAt <= out.startsAt)
    throw new BadRequestException('The end date must be after the start date.');
  if (input.active !== undefined) {
    if (typeof input.active !== 'boolean')
      throw new BadRequestException('Active must be true or false.');
    out.active = input.active;
  }
  return out;
}
