import { escape as escapeHtml } from "../../../vendor/es-toolkit.ts";

/**
 * As `marked`'s own `escape(text, false)`: an entity such as `&amp;` stays one. Code goes through `escapeHtml`, so
 * `&amp;` in code reads `&amp;`.
 */
export const escapeText = (text: string): string => text.replace(/[<>"']|&(?!(#\d{1,7}|#[Xx][a-fA-F0-9]{1,6}|\w+);)/g, escapeHtml);

export const chip = (text: string): string => `<span class="md-chip">${escapeText(text)}</span>`;

export const imageChip = (alt: string | null | undefined): string => chip(alt ? `Image: ${alt}` : "Image");
