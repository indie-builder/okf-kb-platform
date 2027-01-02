Code is truth.
Shift left.
First principles.

## Brand Theme Lock (Non-Negotiable)

- Web UI MUST preserve the PayerMax brand palette defined in `DESIGN.md` and `apps/web/src/styles.css` (`--primary: #256fe8`, `--brand-blue: #3782ff`, `--ok-dot: #00c352`, `--background`/`--sidebar: #f2f5fa`, `--accent: #eaf2ff`, `--accent-foreground`/`--sidebar-accent: #1a56c4`, pure inline SVG in `BrandEmblem.tsx`).
- Never replace the brand palette with grayscale/monochrome or another color system during UI iterations; enforced automatically by `brand-theme-tokens` in `scripts/arch-guard.ts`.

## Desktop-Only Product Scope (PC-First, Mobile Deprecated)

- OKF-KB Web UI is a **PC desktop-only** enterprise product (target viewports `>= 1280px`; standard verification at `1440×900` and `1280×800`).
- Mobile / phone viewports (`< 1024px`, `390px`, touch/coarse-pointer layouts) are **permanently deprecated**: do NOT design for mobile, do NOT add mobile drawers/sheets, hamburger menus, `env(safe-area-inset-*)`, or phone breakpoints. Prioritize PC desktop layout craft, information hierarchy, mouse/keyboard efficiency, and actively strip legacy mobile-only scaffolding when refactoring UI modules.
