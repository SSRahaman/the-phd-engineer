# HTML — images, media and loading performance

This page explains how to write `alt` text, serve the right image file to each screen, reserve space so the page does not jump, and load video and embedded frames without slowing the first view.

> Read on 2026-12-16: MDN's `img`, `picture` and `iframe` pages, its responsive images guide
> and its "HTML performance" lesson, and W3C's `alt` decision tree (updated May 2024). The
> advice on the largest image of the first view and on captions for video is long-standing
> practice and was not re-read on that date.

## `alt` text

Every `img` has an `alt` attribute. What goes in it depends on what the image is for. W3C's
decision tree, in order:

| The image | `alt` |
|---|---|
| Contains text that is also real text nearby, or text that is only decoration | Empty: `alt=""` |
| Contains text that has a function, such as an icon | The function |
| Contains text found nowhere else | That text |
| Is the content of a link or button, and the control cannot be understood without it | Where the link goes or what the button does |
| Adds meaning and is a simple picture or photo | A short description that carries the meaning |
| Adds meaning and is a chart or other complex information | A short label, with the information itself given elsewhere on the page |
| Repeats what nearby text already says | Empty: `alt=""` |
| Is decoration, or not meant for the reader | Empty: `alt=""` |

```html
<!-- A link whose only content is an image: alt is the destination -->
<a href="/"><img src="/logo.svg" alt="Acme home" width="120" height="32" /></a>

<!-- A photo that adds meaning -->
<img src="team.jpg" alt="Five engineers around a whiteboard covered in diagrams"
     width="1200" height="800" />

<!-- Decoration -->
<img src="divider.svg" alt="" width="600" height="12" />

<!-- A chart: the data is in the table that follows -->
<img src="sales-q3.png" alt="Bar chart of third-quarter sales by region; data in the table below"
     width="800" height="450" />
```

- **`alt=""` and a missing `alt` are opposites.** An empty value says "skip this". With no
  attribute at all, MDN notes, some screen readers announce the file name instead.
- Do not start with "image of" or "picture of": the element already says it is an image.
  (Long-standing advice, not re-read.)
- An `input type="image"` and each `area` of an image map need `alt` too.
- A `figure` with a `figcaption` still needs `alt` on its image. The caption says what the
  figure is for in the document; the `alt` says what is in the picture.

## Reserve the space: `width` and `height`

Put both attributes on every `img`, as whole numbers without units, giving the file's real
pixel size. MDN's explanation: they let the browser work out the aspect ratio before the file
arrives and reserve the space, "reducing or even preventing a layout shift" when it loads.

Responsive CSS still works, because the attributes supply the ratio, not a fixed size:

```css
img { max-width: 100%; height: auto; }
```

## The right file for each screen

Two different problems, two different tools.

**Resolution switching: the same picture, at different sizes.** Use `srcset` and `sizes` on
the `img`.

```html
<img
  src="hero-800.jpg"
  srcset="hero-480.jpg 480w, hero-800.jpg 800w, hero-1600.jpg 1600w"
  sizes="(width <= 600px) 100vw, 800px"
  alt="A cyclist crossing a bridge at sunrise"
  width="1600" height="900" />
```

- Each `srcset` entry is a file and its real width, with a `w`.
- `sizes` tells the browser how wide the image will be shown. It takes the first condition
  that is true, uses that width, and picks the first file at least that wide. Without `sizes`
  the browser assumes `100vw`, the full viewport, and downloads too much for a small slot.
- `sizes` takes lengths (`px`, `vw`, `em`), not percentages.
- For an image shown at one fixed size, density descriptors are enough and `sizes` is not
  needed: `srcset="avatar.jpg, avatar-2x.jpg 2x"`.

**Why this cannot be done in CSS or script.** The browser starts downloading images as soon
as it reads the HTML, before it has parsed the page's CSS and JavaScript. Only the markup can
tell it which file to take. A script that swaps `src` later has already paid for the first
download.

**Art direction: a different picture for a different layout.** Use `picture` with `media`.

```html
<picture>
  <source media="(width < 800px)" srcset="team-portrait.jpg" />
  <source media="(width >= 800px)" srcset="team-wide.jpg" />
  <img src="team-wide.jpg" alt="The support team at their desks" width="1600" height="900" />
</picture>
```

**Newer formats with a fallback.** Use `picture` with `type`. A source whose type the browser
does not support is skipped.

```html
<picture>
  <source srcset="photo.avif" type="image/avif" />
  <source srcset="photo.webp" type="image/webp" />
  <img src="photo.jpg" alt="…" width="1200" height="800" />
</picture>
```

- The `img` is required and comes last. Without it nothing is shown. It carries the `alt`, the
  size attributes and `loading`.
- Style the `img`, not the `picture`: `object-fit` and `object-position` go on the `img`.
- Use `media` only for art direction. For plain size switching, `srcset` and `sizes` let the
  browser also weigh pixel density, zoom and the network.

A framework's image component (for example the one in Next.js) writes these attributes for
you. Use it where the project has one, and check its output in the DOM.

## Loading order

| Attribute | Values | Use |
|---|---|---|
| `loading` | `eager` (default), `lazy` | `lazy` for images and iframes that start off screen |
| `fetchpriority` | `high`, `low`, `auto` (default) | `high` for the one image that matters most in the first view |
| `decoding` | `sync`, `async`, `auto` (default) | `async` lets the rest of the page paint without waiting for a large image to decode |

- **Lazy-load only what starts off screen.** A lazy image is not fetched until it nears the
  viewport. On the main image of the first view that delay is the opposite of what you want:
  leave it `eager`, and consider `fetchpriority="high"` on it. (The advice about the first
  view's largest image is long-standing practice, not re-read. `fetchpriority` is in web.dev's
  Baseline 2024 list.)
- **Lazy images need their size attributes most.** MDN singles them out: without `width` and
  `height`, each late arrival moves the page under the reader.
- `loading="lazy"` only defers when JavaScript is enabled, per MDN.
- `sizes="auto"` lets the browser use the image's layout width. It is valid only together
  with `loading="lazy"`. Its support status was not on the page read, so keep a real `sizes`
  value as well until you have checked.

## Video and audio

From MDN's performance lesson:

- **Say how much to preload.** Browsers differ in their default. `preload="none"` downloads
  nothing until the person presses play and shows the `poster` image meanwhile.
  `preload="metadata"` fetches only the length and dimensions.
- **Offer more than one format** with `source` elements and a `type` on each, most efficient
  first. The browser takes the first it can play.
- Text inside the `video` element is the fallback for a browser that cannot play video.

```html
<video controls preload="none" poster="intro-poster.jpg" width="1280" height="720">
  <source src="intro.webm" type="video/webm" />
  <source src="intro.mp4" type="video/mp4" />
  <track kind="captions" src="intro.en.vtt" srclang="en" label="English" default />
  <a href="intro.mp4">Download the introduction video</a>
</video>
```

Long-standing practice, not re-read on the check date: always show `controls`; give speech a
captions `track`; do not autoplay sound; and give `width` and `height` so the player's space is
reserved like an image's.

## Embedded frames

- **`title` on every `iframe`.** It is the frame's name for assistive technology. Without it a
  person has to enter the frame to find out what it is.
- **`loading="lazy"`** for a frame that starts off screen: a map or a video player in the
  footer costs nothing until the reader gets there.
- **`width` and `height`** to reserve the space.
- A frame showing content you do not control also needs `sandbox`; see
  [`security-in-markup.md`](security-in-markup.md).

```html
<iframe src="https://maps.example.com/embed?place=office" title="Map of the office location"
        loading="lazy" width="600" height="400"></iframe>
```

## Sources

- https://www.w3.org/WAI/tutorials/images/decision-tree/
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/img
- https://developer.mozilla.org/en-US/docs/Web/HTML/Guides/Responsive_images
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/picture
- https://developer.mozilla.org/en-US/docs/Learn_web_development/Extensions/Performance/HTML
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe
- https://developer.mozilla.org/en-US/docs/Web/Accessibility/Guides/Understanding_WCAG/Text_labels_and_names
- https://web.dev/baseline/2024
