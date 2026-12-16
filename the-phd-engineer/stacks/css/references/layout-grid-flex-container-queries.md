# CSS — layout: Grid, Flexbox, container queries, logical properties and anchor positioning

This page explains when to use Grid and when Flexbox, how subgrid and container queries work, why to write logical properties, and how to tether one element to another with anchor positioning.

> Read on 2026-12-16: MDN's pages on subgrid, the basic concepts of flexbox, container queries,
> container size and style queries, logical properties, and using anchor positioning. The
> section "Grid essentials" is long-standing behaviour and was not re-read on that date.

## Which layout method

| You have | Use | Why |
|---|---|---|
| Rows and columns that must line up with each other | Grid | Two dimensions are controlled from the container. |
| A single row or column of items that share out space | Flexbox | It lays out one dimension at a time. |
| Nested items that must align to the outer grid's tracks | Subgrid | The child grid borrows the parent's tracks. |
| A component whose layout depends on the room it is given | A container query | It reads the container, not the viewport. |
| A tooltip, menu or label attached to another element | Anchor positioning | The browser keeps the two together. |

Space children with `gap` on the container, in Grid and in Flexbox. Margins on the children put
space on the outside edges too, and every wrapper then needs a correction. (`gap` in Flexbox is
long-standing behaviour. It was not on the Flexbox page read on the check date.)

## Grid essentials

Long-standing behaviour, not re-read on the check date.

```css
.gallery {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(16rem, 100%), 1fr));
  gap: var(--space-4);
}

.page {
  display: grid;
  grid-template-columns: minmax(0, 1fr) min(70ch, 100%) minmax(0, 1fr);
}
```

- `1fr` is short for `minmax(auto, 1fr)`: a track will not shrink below its content's minimum
  size. A long word or a wide image then makes the grid overflow. `minmax(0, 1fr)` lets the track
  shrink. The same cause, in Flexbox, is fixed with `min-inline-size: 0` on the item.
- `repeat(auto-fit, minmax(16rem, 1fr))` gives as many columns as fit, with no media query. The
  inner `min(16rem, 100%)` stops a single column from overflowing a container narrower than
  16rem.
- Name areas with `grid-template-areas` when a layout has named regions. The stylesheet then
  shows the layout as a picture, and a media or container query can redraw it.
- Do not reorder content visually with `order` or by placing items out of source order when the
  order carries meaning. Keyboard focus and screen readers follow the source.

## Subgrid

MDN banner: widely available, since September 2023.

```css
.cards { display: grid; grid-template-columns: repeat(3, 1fr); gap: 1rem; }

.card {
  grid-row: span 3;               /* the card takes three of the parent's rows */
  display: grid;
  grid-template-rows: subgrid;    /* and its own rows are those three tracks */
}
```

With this, the title, body and footer of every card in a row sit on the same lines, whatever
their content lengths.

- Set `subgrid` on `grid-template-columns`, `grid-template-rows` or both, on an element that is a
  grid item of the parent and is itself `display: grid`. It then uses the parent's tracks where
  it spans them, and makes no track list of its own in that dimension.
- **Gaps are inherited** from the parent and can be overridden on the subgrid with its own `gap`.
- **The parent's line names pass in.** You can add names for the subgrid after the keyword:
  `grid-template-columns: subgrid [start] [mid] [end];`. Line numbers restart at 1 inside the
  subgrid.
- **There is no implicit grid in a subgridded dimension.** If more items are auto-placed than
  there are tracks, the extra ones pile into the last track. When the item count is unknown, do
  not subgrid that dimension: use `grid-auto-rows`, and accept that those rows will not line up
  with the parent.

## Flexbox defaults

From MDN's basic concepts page. A new flex container behaves like this:

- Items lie in a row (`flex-direction: row`) and do not wrap (`flex-wrap: nowrap`), so they
  overflow if they cannot fit.
- Items stretch across the cross axis (`align-items: stretch`).
- Items do not grow, and they can shrink (`flex-grow: 0`, `flex-shrink: 1`), from a starting size
  of `flex-basis: auto`.

The `flex` shorthand has four values worth knowing by heart:

| Written | Means | Result |
|---|---|---|
| `flex: initial` | `0 1 auto` | Sized by content; shrinks; does not grow. |
| `flex: auto` | `1 1 auto` | Sized by content, then shares the spare room. |
| `flex: none` | `0 0 auto` | Sized by content; never changes. |
| `flex: 1` | `1 1 0` | Starts from zero, so all such items end up in proportion to their grow factor. |

`flex: 1` and `flex: auto` are not the same: with `auto`, an item with more content stays
larger.

With `flex-wrap: wrap`, each line is laid out as its own flex container. Space is shared within
a line, with no reference to the lines above or below. So wrapped flex items do not form
columns. When they must, the layout is a grid.

## Container queries

Container size queries are in the Baseline 2023 list.

```css
.card-slot { container: card / inline-size; }   /* name / type */

.card { display: grid; gap: var(--space-3); }

@container card (inline-size >= 30rem) {
  .card { grid-template-columns: 12rem 1fr; }
}
```

- A containment context is declared with `container-type`: `inline-size` (query the inline
  dimension), `size` (both dimensions) or `normal` (the default: not a size container).
  `container-name` names it, and `container` is the shorthand, name first:
  `container: sidebar / inline-size`.
- A query with no name uses the nearest ancestor that has a containment context. Name the
  container when layouts nest, so that a new wrapper does not capture the query.
- Queries can test `width`, `height`, `inline-size`, `block-size`, `aspect-ratio` and
  `orientation`, and accept range syntax: `(20rem <= inline-size <= 40rem)`.
- **Query a wrapper, style what is inside it.** The rules inside `@container` apply to
  descendants of the container. The container's own size is under containment, which is what
  prevents a loop where the query changes the size that the query reads. In practice: put
  `container-type` on a slot or wrapper, and the component inside it.
- `container-type: size` needs the element's block size to be set from outside, because its
  content can no longer decide it. Prefer `inline-size` unless you need the height.

**Container query units** measure the query container: `cqw` and `cqh` are 1% of its width and
height, `cqi` and `cqb` 1% of its inline and block size, `cqmin` and `cqmax` the smaller and
larger of `cqi` and `cqb`. With no eligible container they fall back to the small viewport unit
for that axis. They suit padding and type that should scale with the component:
`padding: clamp(1rem, 4cqi, 2rem)`.

**Style queries** test the computed value of a custom property on the container, and need no
`container-type`:

```css
@container style(--density: compact) {
  .row { padding-block: var(--space-1); }
}
```

They became Baseline newly available in May 2026. The MDN guide read on the check date says the
only style feature supported is custom properties. Register the property with `@property` when
its value is a colour or a length, so that equal values written differently still match.

**Fallback.** MDN's suggestion for browsers without container queries is a Grid or Flexbox layout
plus a media query for narrow viewports. Write that as the base, and the `@container` rules after
it.

## Logical properties

Logical properties are named for the flow of text, not for the sides of the screen. The inline
dimension runs along a line of text, and the block dimension runs across the lines. In English
that is horizontal and vertical. In Arabic the inline start is on the right, and in vertical
Japanese the dimensions swap.

| Physical | Logical |
|---|---|
| `width`, `height` | `inline-size`, `block-size` (and `min-`, `max-` forms) |
| `margin-left`, `margin-right` | `margin-inline-start`, `margin-inline-end`, or `margin-inline` for both |
| `margin-top`, `margin-bottom` | `margin-block-start`, `margin-block-end`, or `margin-block` |
| `padding-*` | `padding-inline`, `padding-block` and their `-start` and `-end` forms |
| `top`, `right`, `bottom`, `left` | `inset-block-start`, `inset-inline-end`, `inset-block-end`, `inset-inline-start`; `inset-inline`, `inset-block` |
| `border-left` | `border-inline-start` (with `-color`, `-style`, `-width` forms) |
| `border-top-left-radius` | `border-start-start-radius` |

Values have logical forms too. MDN lists `text-align`, `float`, `clear`, `resize` and
`caption-side` as properties that take flow-relative values, such as `text-align: start`.

Use physical properties only when the thing really is tied to the screen, such as a shadow that
always falls downward.

## Anchor positioning

MDN's banner on `position-anchor`: newly available since September 2026. It is among the newest
features in this skill. Check the project's target, and keep a plain fallback.

```css
.trigger { anchor-name: --menu-trigger; }

.menu {
  position: absolute;                 /* absolute or fixed is required */
  position-anchor: --menu-trigger;
  position-area: bottom span-right;   /* the row below the trigger: centre and right tiles */
  margin-block-start: 0.25rem;
}
```

- The anchor gets a name with `anchor-name`, which must be a dashed identifier. The positioned
  element must be `position: absolute` or `fixed`, and names its anchor with `position-anchor`.
- `position-anchor` alone moves nothing. Place the element in one of two ways:
  - **`position-area`** treats the anchor as the centre tile of a 3 by 3 grid. `top left` puts
    the element in the top-left tile, `bottom center` under the anchor, and `span-` values such
    as `top span-left` cover two tiles.
  - **`anchor()`** inside an inset property: `left: anchor(right)` puts the element's left edge on
    the anchor's right edge. `anchor()` takes a fallback as its second argument, used when no
    anchor is found.
- `justify-self: anchor-center` or `align-self: anchor-center` centres the element on its
  anchor.
- `anchor-size()` sizes the element from the anchor: `inline-size: anchor-size(width)`.
- When several elements share an anchor name, the last one in source order is used.
- A popover opened by its invoking control gets an implicit anchor: no `anchor-name` is needed.
- Overflow handling (`position-try-fallbacks`, `@position-try`, `position-visibility`) has its
  own MDN guide, which was not read on the check date. Read it before promising that a menu will
  flip when it hits the viewport edge.

Anchoring is visual only. The page read says nothing about accessibility. Do not assume the
browser links the two elements for assistive technology: the relationship must come from the
markup (see the `html` skill).

## Sources

- https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Grid_layout/Subgrid
- https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Flexible_box_layout/Basic_concepts
- https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Containment/Container_queries
- https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Containment/Container_size_and_style_queries
- https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Logical_properties_and_values
- https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Anchor_positioning/Using
- https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/position-anchor
- https://web.dev/baseline/2023
- https://web.dev/blog/baseline-digest-may-2026
