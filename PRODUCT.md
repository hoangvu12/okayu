# Product

## Register

product

## Users

One person, mostly the maker himself and like-minded anime fans, sitting at a home desk in the evening. They have a stack of Japanese subtitle files (`.srt` / `.vtt` / `.ass`) for a season they want to watch, and they want them translated into their language before a binge. They are comfortable with fansub/release-group jargon (SubsPlease, Nekomoe, jimaku.cc) and want to queue a whole season at once, not translate one file at a time. Sessions are occasional but batch-heavy: 1 file some nights, 12–24 the next.

## Product Purpose

Okayu turns a folder of foreign-language subtitles into watchable ones, in bulk, without breaking their timing. It pulls subs either from local uploads or straight from jimaku.cc search, translates them with a free/cheap LLM (Antigravity Gemini by default), and keeps line timing byte-safe. Success = "I dropped in a season, picked a language, hit go, and got clean downloadable subs a few minutes later, and I can re-run any of them in another language without starting over."

## Brand Personality

Cozy, unhurried, quietly personal. Named after Nekomata Okayu (the onigiri-loving Hololive cat) and after okayu (rice porridge): comfort food, evening, warmth. Three words: warm, calm, capable. The tool should feel like a well-worn desk lamp, not a cockpit. Personality lives in restraint and warmth, not in cartoon mascots or emoji spam.

## Anti-references

- Generic shadcn/ui dark-mode starter: pure `#050505` black, white primary button, everything in identical bordered `rounded-xl` cards, flat one-size type. This is exactly what it must stop looking like.
- Crypto/gamer "neon on black" and clinical SaaS blue-black dashboards.
- Cartoonish anime-fan-site clutter: mascot art, sparkles, gradient banners, rainbow tags.
- Enterprise density/coldness (Jira). This is a personal tool, it can breathe.

## Design Principles

- **Warmth over neutrality.** Every neutral is tinted toward plum/charcoal; the surface feels like evening lamplight, never clinical.
- **Hierarchy through rhythm.** Emphasis comes from scale, weight, and spacing contrast, not from wrapping each thing in its own box. Few borders, deliberate whitespace.
- **The queue is the product.** Getting many files in, translated, and back out is the core loop; it must never dead-end. Finished work stays visible and re-runnable.
- **Calm feedback.** Progress and state are legible and quiet: no spinners-as-decoration, no celebration confetti. The tool disappears into the task.
- **Earned familiarity.** Standard controls behave the way power users of Linear/Raycast expect. Surprise is spent only on warmth and small moments, never on reinventing a select box.

## Accessibility & Inclusion

WCAG AA contrast on the warm-dark surface (test the muted-foreground and accent against the tinted charcoal, not against pure black). Respect `prefers-reduced-motion`. Keyboard-operable queue, search, and accordions. Never encode state in color alone (pair the accent with an icon or label for done/error).
