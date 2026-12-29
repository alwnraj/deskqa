export const WARM_INK_DARK = "#1c1a17";
export const WARM_PARCHMENT_LIGHT = "#fcfbf8";

/**
 * Canonical Warm Ink & Parchment CSS design tokens shared by DeskQA v2 HTML
 * surfaces (`report.html` and the `deskqa record` canvas). Every text pair
 * clears WCAG 2.1 AA (>= 4.5:1) and `--border-control` clears WCAG 1.4.11
 * (>= 3.0:1) across both Light and Dark color schemes, plus high-contrast
 * (`prefers-contrast: more`). Consumer stylesheets add `forced-colors: active`
 * overrides suited to their own controls and status indicators.
 */
export const WARM_INK_TOKENS_CSS = `
    :root {
      color-scheme: light dark;
      --font-display: "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif;
      --font-ui: "Avenir Next", "Segoe UI", "Helvetica Neue", ui-sans-serif, sans-serif;
      --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      --bg-app: #f6f4ef;
      --bg-surface: #fcfbf8;
      --bg-surface-hover: #f2efe8;
      --bg-alt: #ede9e0;
      --bg-alt-hover: #e4dfd4;
      --border-subtle: #cfc8b8;
      --border-control: #7f7665;
      --text-primary: #1c1a17;
      --text-secondary: #544e44;
      --accent: #184e77;
      --accent-hover: #133f60;
      --accent-soft: #e6eff5;
      --accent-text: #fcfbf8;
      --pass-bg: #dff3e6;
      --pass-text: #14532d;
      --fail-bg: #fce8e8;
      --fail-text: #a91d22;
      --warn-bg: #fef3c7;
      --warn-text: #78350f;
      --ease: cubic-bezier(0.25, 1, 0.5, 1);
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg-app: #161513;
        --bg-surface: #22201c;
        --bg-surface-hover: #2c2924;
        --bg-alt: #1b1916;
        --bg-alt-hover: #26231e;
        --border-subtle: #3d3831;
        --border-control: #887f72;
        --text-primary: #f3efe6;
        --text-secondary: #c2b9aa;
        --accent: #6cb2e2;
        --accent-hover: #8ac4ea;
        --accent-soft: #1a2a36;
        --accent-text: #101923;
        --pass-bg: #153322;
        --pass-text: #8ee0ab;
        --fail-bg: #3d191a;
        --fail-text: #f28b82;
        --warn-bg: #3b2a0f;
        --warn-text: #fcd34d;
      }
    }
    @media (prefers-contrast: more) {
      :root {
        --border-subtle: #7f7665;
        --border-control: #3a342c;
        --text-secondary: #2e2a24;
        --accent: #0f3654;
        --accent-hover: #0a263d;
        --pass-bg: #d4eedc;
        --pass-text: #0f4424;
        --fail-bg: #fde2e2;
        --fail-text: #8c1317;
      }
    }
    @media (prefers-color-scheme: dark) and (prefers-contrast: more) {
      :root {
        --border-subtle: #887f72;
        --border-control: #d6cfc2;
        --text-secondary: #e7e1d5;
        --accent: #8ac4ea;
        --accent-hover: #add5f0;
        --accent-text: #0b1117;
        --pass-bg: #102a1b;
        --pass-text: #a5ebb9;
        --fail-bg: #311213;
        --fail-text: #ffaba3;
      }
    }
    [hidden] { display: none !important; }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      clip-path: inset(50%);
      white-space: nowrap;
      border: 0;
    }
`;
