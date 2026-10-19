// Mise en page HTML (table-based, CSS inline) et texte brut des emails — UI-SPEC Surface 6.
// Toute valeur dynamique HTML passe par escapeHtml (T-01-10).
import { ctaBackground, escapeHtml, safeLogoUrl, type MailLocale } from "./mail-helpers";

export interface MailBranding {
  orgName: string;
  logo: string | null;
  brandColor: string | null;
}

export interface LayoutOptions {
  locale: MailLocale;
  branding: MailBranding;
  paragraphs: string[];
  cta?: { label: string; url: string };
  /** Texte du repli de lien (déjà interpolé avec l'URL), affiché sous le bouton / en texte brut. */
  linkFallback?: string;
  footer: string;
}

const TEXT_COLOR = "#0f172a";
const MUTED_COLOR = "#64748b";
const BORDER_COLOR = "#e2e8f0";
const FONT = "font-family: Arial, Helvetica, sans-serif;";

function renderHeader(branding: MailBranding): string {
  const logo = safeLogoUrl(branding.logo);
  const content = logo
    ? `<img src="${escapeHtml(logo)}" alt="${escapeHtml(branding.orgName)}" style="max-height: 48px; display: block; border: 0;">`
    : `<span style="font-size: 20px; line-height: 28px; font-weight: 600; color: ${TEXT_COLOR};">${escapeHtml(branding.orgName)}</span>`;
  return `<tr><td style="padding: 16px 24px; border-bottom: 1px solid ${BORDER_COLOR};">${content}</td></tr>`;
}

function renderCta(cta: { label: string; url: string }, brandColor: string | null): string {
  return (
    `<p style="margin: 24px 0 16px 0;"><a href="${escapeHtml(cta.url)}" ` +
    `style="display: inline-block; padding: 16px 24px; border-radius: 6px; background: ${ctaBackground(brandColor)}; ` +
    `color: #ffffff; font-size: 14px; font-weight: 600; text-decoration: none;">${escapeHtml(cta.label)}</a></p>`
  );
}

export function renderLayout(opts: LayoutOptions): string {
  const paragraphs = opts.paragraphs
    .map((p) => `<p style="margin: 0 0 16px 0; font-size: 14px; line-height: 21px; color: ${TEXT_COLOR};">${escapeHtml(p)}</p>`)
    .join("");
  const cta = opts.cta ? renderCta(opts.cta, opts.branding.brandColor) : "";
  const fallback = opts.linkFallback
    ? `<p style="margin: 0; font-size: 12px; line-height: 18px; color: ${MUTED_COLOR}; word-break: break-all;">${escapeHtml(opts.linkFallback)}</p>`
    : "";
  return (
    `<!DOCTYPE html>\n<html lang="${opts.locale}"><head><meta charset="utf-8"></head>` +
    `<body style="margin: 0; padding: 24px 0; background: #f8fafc; ${FONT}">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width: 560px; background: #ffffff; border: 1px solid ${BORDER_COLOR}; border-radius: 8px;">` +
    renderHeader(opts.branding) +
    `<tr><td style="padding: 24px;">${paragraphs}${cta}${fallback}</td></tr>` +
    `<tr><td style="padding: 16px 24px; font-size: 12px; line-height: 18px; color: ${MUTED_COLOR}; border-top: 1px solid ${BORDER_COLOR};">${escapeHtml(opts.footer)}</td></tr>` +
    `</table></td></tr></table></body></html>`
  );
}

/** Texte brut : mêmes blocs séparés par une ligne vide, URL en clair. */
export function renderTextLayout(opts: LayoutOptions): string {
  const blocks = [...opts.paragraphs];
  if (opts.linkFallback) blocks.push(opts.linkFallback);
  blocks.push(opts.footer);
  return blocks.join("\n\n") + "\n";
}
