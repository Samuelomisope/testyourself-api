import { BadRequestException } from '@nestjs/common';

export const ANNOUNCEMENT_TEMPLATES = ['custom', 'classroom'] as const;
export type AnnouncementTemplate = (typeof ANNOUNCEMENT_TEMPLATES)[number];

/** A missing template means the usual title-and-message email. Anything unknown is refused so a typo never sends the wrong email. */
export function resolveAnnouncementTemplate(
  value: unknown,
): AnnouncementTemplate {
  if (value === undefined || value === null || value === '') return 'custom';
  if (
    typeof value === 'string' &&
    (ANNOUNCEMENT_TEMPLATES as readonly string[]).includes(value)
  )
    return value as AnnouncementTemplate;
  throw new BadRequestException(
    `Unknown email template. Use one of: ${ANNOUNCEMENT_TEMPLATES.join(', ')}.`,
  );
}
