// One shared layout for every UniLib email. Built the way email clients need: nested tables, inline styles, no <style>
// block, no flex/grid, no web fonts and no images beyond the logo, so it renders in Gmail, Outlook and phone clients.

export const BRAND = { name: 'UniLib', url: 'https://unilib.com.ng', logo: 'https://unilib.com.ng/favicon.png', color: '#7c3aed', dark: '#4c1d95', deep: '#1e1b4b', tint: '#f5f3ff', tintLine: '#ede9fe', tagline: 'Study smarter, learn together' };

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

export function escapeHtml(value: string): string {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}

/** Plain text to paragraphs: escaped, blank lines split paragraphs, single line breaks stay. */
export function paragraphsFromText(text: string): string[] {
  return String(text ?? '').split(/\n{2,}/).map((part) => part.trim()).filter(Boolean);
}

export type EmailContent = {
  /** The grey preview line shown beside the subject in an inbox. Plain text. */
  preheader: string;
  heading: string;
  /** A larger opening line shown under the heading in the coloured top section. Plain text. */
  lead?: string;
  /** Cards for a short list of things to do or try: a title and one line each. Plain text. */
  items?: Array<{ title: string; text: string }>;
  /** Up to three big numbers, such as tasks left or days to an exam. Plain text values. */
  stats?: Array<{ value: string; label: string }>;
  /** One large figure, such as a payment amount. Plain text. */
  highlight?: { label: string; value: string; sub?: string };
  /** Plain text paragraphs. They are escaped here, so never pass HTML. */
  paragraphs: string[];
  button?: { label: string; url: string };
  /** A small line under the button, such as what to do if the button does not work. Plain text. */
  note?: string;
  /** Why the person is getting this email. Plain text. */
  reason?: string;
  /** A link in the footer, such as unsubscribe. Shown as text with the URL in the plain-text version. */
  footerLink?: { label: string; url: string };
  /** Rows of label and value for internal emails, such as a feedback notice. Plain text. */
  details?: Array<{ label: string; value: string }>;
};

const p = (text: string) => `<p style="margin:0 0 16px 0;font-family:${FONT};font-size:16px;line-height:26px;color:#374151;">${escapeHtml(text).replace(/\n/g, '<br>')}</p>`;

function itemCards(items: Array<{ title: string; text: string }>): string {
  const rows = items.map((item) => `<tr><td bgcolor="${BRAND.tint}" style="background-color:${BRAND.tint};border-radius:12px;padding:14px 16px;">
<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%"><tr>
<td width="40" valign="top" style="padding-right:14px;"><table role="presentation" border="0" cellpadding="0" cellspacing="0"><tr><td width="36" height="36" align="center" valign="middle" bgcolor="${BRAND.color}" style="width:36px;height:36px;border-radius:10px;background-color:${BRAND.color};font-family:${FONT};font-size:17px;line-height:36px;font-weight:800;color:#ffffff;">${escapeHtml(item.title.trim().charAt(0).toUpperCase())}</td></tr></table></td>
<td valign="top" style="font-family:${FONT};font-size:15px;line-height:22px;color:#4b5563;"><strong style="display:block;font-size:16px;line-height:22px;color:#111827;">${escapeHtml(item.title)}</strong>${escapeHtml(item.text)}</td>
</tr></table></td></tr><tr><td height="10" style="font-size:0;line-height:0;">&nbsp;</td></tr>`).join('');
  return `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="margin:0 0 12px 0;">${rows}</table>`;
}

function statTiles(stats: Array<{ value: string; label: string }>): string {
  const tiles = stats.slice(0, 3).map((stat, index) => `${index ? '<td width="10" style="font-size:0;line-height:0;">&nbsp;</td>' : ''}<td align="center" valign="top" bgcolor="${BRAND.tint}" style="background-color:${BRAND.tint};border-radius:12px;padding:16px 8px;">
<div style="font-family:${FONT};font-size:32px;line-height:36px;font-weight:800;color:${BRAND.dark};">${escapeHtml(stat.value)}</div>
<div style="font-family:${FONT};font-size:13px;line-height:18px;color:#6b7280;padding-top:4px;">${escapeHtml(stat.label)}</div></td>`).join('');
  return `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="margin:4px 0 20px 0;"><tr>${tiles}</tr></table>`;
}

function highlightCard(h: { label: string; value: string; sub?: string }): string {
  return `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="margin:4px 0 20px 0;"><tr><td align="center" bgcolor="${BRAND.tint}" style="background-color:${BRAND.tint};border-radius:12px;padding:22px 16px;">
<div style="font-family:${FONT};font-size:14px;line-height:20px;color:#6b7280;">${escapeHtml(h.label)}</div>
<div style="font-family:${FONT};font-size:38px;line-height:46px;font-weight:800;color:${BRAND.dark};padding:2px 0;">${escapeHtml(h.value)}</div>${h.sub ? `<div style="font-family:${FONT};font-size:14px;line-height:20px;color:#374151;">${escapeHtml(h.sub)}</div>` : ''}</td></tr></table>`;
}

function button(label: string, url: string): string {
  const safeUrl = escapeHtml(url);
  return `<table role="presentation" border="0" cellpadding="0" cellspacing="0" style="margin:12px 0 8px 0;"><tr><td align="center" bgcolor="${BRAND.color}" style="border-radius:12px;">
<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" href="${safeUrl}" style="height:48px;v-text-anchor:middle;width:220px;" arcsize="20%" stroke="f" fillcolor="${BRAND.color}"><w:anchorlock/><center style="color:#ffffff;font-family:Arial,sans-serif;font-size:16px;font-weight:bold;">${escapeHtml(label)}</center></v:roundrect><![endif]-->
<!--[if !mso]><!--><a href="${safeUrl}" target="_blank" style="display:inline-block;padding:16px 32px;font-family:${FONT};font-size:16px;font-weight:700;line-height:20px;color:#ffffff;text-decoration:none;border-radius:12px;background-color:${BRAND.color};">${escapeHtml(label)}</a><!--<![endif]-->
</td></tr></table>`;
}

function detailsTable(rows: Array<{ label: string; value: string }>): string {
  const cells = rows.map((row, index) => `<tr><td valign="top" style="padding:11px 12px 11px 16px;${index ? `border-top:1px solid ${BRAND.tintLine};` : ''}font-family:${FONT};font-size:14px;line-height:20px;color:#6b7280;white-space:nowrap;">${escapeHtml(row.label)}</td><td valign="top" style="padding:11px 16px 11px 0;${index ? `border-top:1px solid ${BRAND.tintLine};` : ''}font-family:${FONT};font-size:14px;line-height:20px;font-weight:600;color:#111827;">${escapeHtml(row.value).replace(/\n/g, '<br>')}</td></tr>`).join('');
  return `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" bgcolor="${BRAND.tint}" style="margin:0 0 20px 0;background-color:${BRAND.tint};border-radius:12px;">${cells}</table>`;
}

export function renderEmailHtml(content: EmailContent): string {
  const body = content.paragraphs.map(p).join('');
  const reason = content.reason ?? `You are receiving this because you have a ${BRAND.name} account.`;
  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light only">
<meta name="supported-color-schemes" content="light only">
<title>${escapeHtml(content.heading)}</title>
<!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]-->
</head>
<body style="margin:0;padding:0;background-color:#eceaf4;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:#eceaf4;font-size:1px;line-height:1px;">${escapeHtml(content.preheader)}&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;</div>
<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" bgcolor="#eceaf4" style="background-color:#eceaf4;"><tr><td align="center" style="padding:24px 12px;">
<!--[if mso]><table role="presentation" border="0" cellpadding="0" cellspacing="0" width="600"><tr><td><![endif]-->
<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="max-width:600px;">
<tr><td bgcolor="${BRAND.deep}" style="background-color:${BRAND.deep};border-radius:18px 18px 0 0;padding:18px 28px;">
<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%"><tr>
<td valign="middle" width="44" style="padding-right:12px;"><img src="${BRAND.logo}" width="36" height="36" alt="" style="display:block;border:0;border-radius:9px;"></td>
<td valign="middle" style="font-family:${FONT};font-size:20px;line-height:26px;font-weight:800;color:#ffffff;letter-spacing:0.4px;">${BRAND.name}</td>
<td valign="middle" align="right" style="font-family:${FONT};font-size:12px;line-height:18px;color:#c4b5fd;">${escapeHtml(BRAND.tagline)}</td>
</tr></table></td></tr>
<tr><td bgcolor="${BRAND.color}" style="background-color:${BRAND.color};padding:36px 28px ${content.lead ? '36px' : '32px'} 28px;">
<h1 style="margin:0${content.lead ? ' 0 14px 0' : ''};font-family:${FONT};font-size:30px;line-height:38px;font-weight:800;color:#ffffff;">${escapeHtml(content.heading)}</h1>${content.lead ? `
<p style="margin:0;font-family:${FONT};font-size:18px;line-height:28px;color:#ede9fe;">${escapeHtml(content.lead).replace(/\n/g, '<br>')}</p>` : ''}
</td></tr>
<tr><td bgcolor="#ffffff" style="background-color:#ffffff;padding:30px 28px 26px 28px;">
${content.highlight ? highlightCard(content.highlight) : ''}${content.stats?.length ? statTiles(content.stats) : ''}${body}${content.items?.length ? itemCards(content.items) : ''}${content.details?.length ? detailsTable(content.details) : ''}${content.button ? button(content.button.label, content.button.url) : ''}${content.note ? `<p style="margin:16px 0 0 0;font-family:${FONT};font-size:13px;line-height:20px;color:#6b7280;">${escapeHtml(content.note)}</p>` : ''}
</td></tr>
<tr><td bgcolor="${BRAND.deep}" style="background-color:${BRAND.deep};border-radius:0 0 18px 18px;padding:24px 28px 26px 28px;">
<p style="margin:0 0 10px 0;font-family:${FONT};font-size:13px;line-height:20px;color:#c4b5fd;">${escapeHtml(reason)}</p>${content.footerLink ? `<p style="margin:0 0 10px 0;font-family:${FONT};font-size:13px;line-height:20px;"><a href="${escapeHtml(content.footerLink.url)}" style="color:#e9d5ff;text-decoration:underline;">${escapeHtml(content.footerLink.label)}</a></p>` : ''}
<p style="margin:0;font-family:${FONT};font-size:13px;line-height:20px;color:#a5b4fc;"><a href="${BRAND.url}" style="color:#ffffff;text-decoration:none;font-weight:700;">${BRAND.name}</a> &middot; <a href="${BRAND.url}/privacy" style="color:#c4b5fd;text-decoration:underline;">Privacy</a> &middot; <a href="${BRAND.url}/terms" style="color:#c4b5fd;text-decoration:underline;">Terms</a></p>
<p style="margin:12px 0 0 0;font-family:${FONT};font-size:12px;line-height:18px;color:#8b8fc7;">If this email landed in spam, mark it as "Not spam" so you keep getting updates from ${BRAND.name}.</p>
</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body>
</html>`;
}

/** The plain-text twin of the same email, for clients and filters that prefer it. */
export function renderEmailText(content: EmailContent): string {
  const lines = [content.heading, '', ...(content.lead ? [content.lead, ''] : []), ...(content.highlight ? [`${content.highlight.label}: ${content.highlight.value}${content.highlight.sub ? ` (${content.highlight.sub})` : ''}`, ''] : []), ...(content.stats?.length ? [...content.stats.map((stat) => `${stat.value} ${stat.label}`), ''] : []), ...content.paragraphs.flatMap((part) => [part, '']), ...(content.items?.length ? [...content.items.map((item) => `- ${item.title}: ${item.text}`), ''] : [])];
  if (content.details?.length) lines.push(...content.details.map((row) => `${row.label}: ${row.value}`), '');
  if (content.button) lines.push(`${content.button.label}: ${content.button.url}`, '');
  if (content.note) lines.push(content.note, '');
  lines.push('--', content.reason ?? `You are receiving this because you have a ${BRAND.name} account.`, ...(content.footerLink ? [`${content.footerLink.label}: ${content.footerLink.url}`] : []), `${BRAND.name} - ${BRAND.tagline} - ${BRAND.url}`);
  return lines.join('\n');
}
