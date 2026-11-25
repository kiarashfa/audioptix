import type { BrandConfig } from './brand.ts';

/**
 * Social card of audioptix: the one image used for link previews and for the GitHub social preview.
 * Edit the values below and run `npm run brand`; the layout itself is in brand.ts.
 * Paths are relative to the folder that holds `public/`.
 */
export default {
  name: 'audioptix',
  // The wordmark as HTML. The families are the ones listed in `fonts`; an accent letter is a coloured span.
  wordmark: `<span style="font-family:Cormorant;font-style:italic;font-weight:500">AudiOptix</span>`,
  wordmarkSize: 150,
  // One short creative line, specific to this project.
  line: 'Your music, in motion.',
  background: '#0a0907',
  // Accent: rules, diamonds, first glow and most lights. Secondary: second glow and some lights.
  primary: '#e8c898',
  secondary: '#a8743a',
  // The icon tile shown on the card.
  icon: 'public/favicon/icon-512.png',
  bodyFont: 'Inter',
  fonts: [
    {
      family: 'Cormorant',
      file: 'scripts/brand/fonts/cormorant-garamond-500-italic.woff',
      weight: 500,
      style: 'italic',
    },
    { family: 'Inter', file: 'scripts/brand/fonts/inter-400-normal.woff', weight: 400 },
  ],
  output: 'public/og-image.jpg',
} satisfies BrandConfig;
