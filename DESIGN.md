# Design system: Amigo Secreto

Festive but restrained: the season shows in the color, not in decoration. It has to stay easy to read while managing lists on a phone, and each screen answers one question first: where is this, and what do I do next?

## Color

Tokens live in `src/app/globals.css` and follow the system appearance, light or dark.

- **Accent, deep green:** primary actions, the current stage, selection, progress.
- **Festive, warm red (`text-festive`, `bg-festive-soft`):** small brand moments only, such as the logo mark. Never for status. Errors use `danger`.
- **Neutrals carry a slight green tint** in both modes, so surfaces feel related to the accent.
- **Status:** success, warning and danger, always with an icon and a label, never color alone. A person's status is a `StatusGlyph` and `StatusText` (`(panel)/_components/status-display.tsx`), which borrow WhatsApp's own ticks, and take their color from `src/domain/delivery/derive.ts`. `Chip` with `variant="soft"` is for the few states with no glyph, such as an Event's stage (`StageChip`). Stage colors live in `src/domain/stage.ts`.
- Text wears text tokens: `text-muted` or `text-foreground`. Only `text-danger` is allowed to color a sentence, and only when something went wrong.

## Type

- **Fraunces (`font-display`):** page titles, Event names and the stage card's headline.
- **Figtree:** everything else. Numbers use `tabular-nums`.
- Section labels are short and sentence case, never all caps.

## Layout

- Mobile-first. One column on a phone; pages cap their own width inside the shell's `max-w-5xl`.
- The Event page goes to two columns at `lg`: the header and stage card stay in view on the left, the tabs scroll on the right.
- Lists are one surface with divided rows, grouped under small labels by what the admin would do about them. Don't nest surfaces.
- Primary actions are full width in the stage card, within reach of the thumb. Bulk actions go in a floating `ActionBar`.

## Hierarchy

The Event page's first screen is the **stage card** (`eventos/[id]/_stage/`): the `Stepper`, a headline in words ("4 de 5 responderam"), the supporting measure, and the one thing to do next as the only solid button. Everything else recedes:

- Each stage writes its own headline and decides its own primary. While people are pending the primary is reminding them, and closing the form is the outline button beside it.
- Tabs are the quiet underlined variant, and appear only once they can hold something: no Votes before the form goes out, no Result before the draw. They keep their order, so a tab stays where the thumb remembers it.
- A row carries one line of state and at most one action. Per-row actions are quiet icon buttons until they're the thing that row needs: `Reenviar` only gets words on a failed message.
- Selection is opt-in behind `Selecionar`, so rows don't show checkboxes nobody asked for.
- In the Tally, an option's count has a 4 px bar scaled to the top count: accent for the winner, warning for an unsettled tie, muted otherwise. In its people list, accent marks what the admin decided by hand.
- Someone who isn't participating reads "Não participa" in the neutral tone. Red is for things that went wrong. That includes legacy rows with `answerStatus: "declined"`, and the interface never mentions declining.

## Screens

- **Events list:** grouped into Em andamento and Concluídos, as cards in two columns from `sm` up, each with one line in the Event's own terms ("3 de 6 responderam").
- **Person page:** where they stand, then their answer, then the name, then removal. Their status comes from invites only (`listPeopleWithStatus`), since a per-person status of any other kind would reveal the draw (`docs/adr/0004`).
- **Forms:** save buttons appear only when there's something to save. Locked sections say why in the `SectionHeader` description. On a phone, a form dialog is a flush bottom sheet with its actions pinned.
- **Confirmations** that outlive a dialog are a default toast with a colored icon. `toast.success` colors the sentence, which breaks the rule on text color.

## Shared pieces

In `(panel)/_components/`:

- `PageHeader`: the way up, the title, one muted line of context.
- `SectionHeader`: a block's name, an optional count and at most one quiet action.
- `StatusGlyph`, `StatusText`: a person's or message's state.
- `StatGrid`: up to four counts that support a headline, which still fit at 320 px.
- `StageChip`: an Event's stage, with its icon.
- `IconAction`: the quiet icon button with its tooltip and label.
- `BrandScreen`: the larger brand tile, a title, a quiet line and one action, for `/entrar`, the 404 and the error page.
- `PageSkeleton`, `HeaderSkeleton`, `RowsSkeleton`: `loading.tsx`, in the page's shape.

## Components

Use HeroUI before writing custom UI, and follow the `heroui-pro-design-taste` skill:

- `Stepper` for the wizard and the stage card.
- `ListView` + `ActionBar` for people.
- `EmptyState` whenever a list or area has nothing yet.
- A person's details have their own page, `/eventos/[id]/pessoas/[personId]`, reached from their row.
- `Skeleton`s in the page's shape while a page loads (`loading.tsx`).
- Controls a thumb hits are at least 40 px on a phone, which is HeroUI's default height there, so buttons don't use `size="sm"`. `screens.spec` checks this at every stage.
- `@gravity-ui/icons` is the one icon set. Icon-only buttons have a `Tooltip` and an `aria-label`.
- No emojis in the interface.

Screenshots come from `npm run rehearsal`, and land in `screenshots/`. Dialogs show their backdrop over one screen's height, because the page shot is taller than the viewport.
