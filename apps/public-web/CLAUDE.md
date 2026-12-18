@AGENTS.md

## Site navigation: the interaction is fixed

The owner has approved how the top navigation (`components/layout/SiteNav.tsx`) behaves. A redesign may change how it
looks (colours, type, spacing, borders, radii, imagery) but must not change how it works. Keep all of this:

- Desktop: Products and Who it's for open wide (mega) menus over a soft page backdrop. Hovering or focusing an item swaps
  the picture and caption in the menu's preview panel, with the same animation.
- An outside press or Escape closes an open menu, and Escape returns focus to the trigger that opened it.
- The bar is sticky at the top of the page and always opaque; its border firms up once the page scrolls or a menu opens.
- The round switch button beside the logo stays there and moves between the providers and patients sites.
- Phone: the menu opens full screen and each group expands and collapses on tap.
- The Search button in the bar opens the search palette. While search is open, Escape closes only the search. (The
  "⌘ K" label beside it is a hint only: no keyboard shortcut is wired up today.)
- Reduced motion is still respected.

Changing any of these needs the owner's explicit approval first.
