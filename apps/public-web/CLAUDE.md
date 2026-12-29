@AGENTS.md

## Site navigation: the interaction is fixed

The owner has approved how the top navigation (`components/layout/SiteNav.tsx`) behaves. A redesign may change how it
looks (colours, type, spacing, borders, radii, imagery) but must not change how it works. Keep all of this:

- Desktop: Products and Who it's for open wide (mega) menus over a soft page backdrop. Hovering or focusing an item swaps
  the picture and caption in the menu's preview panel, with the same animation.
- An outside press or Escape closes an open menu, and Escape returns focus to the trigger that opened it.
- The bar is sticky at the top of the page and always opaque. It lies flat on the page with no box (owner, 2026-12-19); a hairline appears under it once the page scrolls.
- Above the bar, a plain audience bar offers "For patients" and "For providers" (owner, 2026-12-18): two equal halves
  across the top of a phone screen, side by side at the start of the page on wider screens. It scrolls away; the bar stays.
  Each half carries its small illustration, and the selected half is only subtly marked (owner, 2026-12-19). The home
  address opens the providers page.
- First visit (owner, 2026-12-27): on a first visit to the home address a chooser fixed to the window asks who the visitor
  is, patients in the top half, providers in the bottom half, nothing to scroll. The picked half's illustration and words
  glide up and shrink into their place in the audience bar while the rest fades (`AudienceChooser.tsx`). It shows when a visit
  starts at the main website's home address from outside the site, never while moving around the site (any Health ID
  address counts as the site), and never on a product's own site or the patient app (owner, 2026-12-29); nothing is stored in the browser.
- Phone: the menu opens full screen and each group expands and collapses on tap.
- On phones the Search button in the bar opens the search palette; on wider screens the bar shows no Search button (owner, 2026-12-19) and ⌘ K / Ctrl K from anywhere on the page opens it. While search is
  open, Escape closes only the search.
- Reduced motion is still respected.

Changing any of these needs the owner's explicit approval first.
