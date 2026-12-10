# Vision

Where interpolateProjection is headed. Every design choice is checked against this so nothing built now paints the end state into a corner. Working rules for the effort live in [CLAUDE.md](CLAUDE.md).

## Mission

A library-grade suite of pure TypeScript functional utilities, d3-native. Its centerpiece is the box: any two projections in, the best interpolation between them out.

- Best: the smoothest thing to watch, weighed together with speed. 60 fps on modest hardware is the target; a pick near double another passing strategy's frame cost is suspect.
- Any pair: the box works from what a projection is, never from its name. No pair and no projection gets a patch; a fix is a generic strategy or a computed trait.
- Correct before fast: how the box decides stays open until its picks are right.
- The strategy set is open: a new generic strategy is welcome wherever every current one shows an artifact.
- A person's eye defines the artifacts; math detects them. Recorded verdicts calibrate the detectors and never ship.
- Everything useful on the way is exported: trait readers, detectors, clips, the bench.

## Glossary

One meaning per word, here, in code and in conversation.

### Blends

- **Pair**: two projections, unordered; it plays both ways, so each is two directed pairs.
- **End**: the start or the target projection of a blend, drawn alone at t = 0 or t = 1.
- **Blend**, **interpolation**: the frames between the ends, a function of t. Never morph or transform.
- **Frame**: the projection a blend gives at one t.
- **Strategy**: a cut and a turn; `CUTS` and `TURNS` describe each one.
- **Cut**: how the sphere is opened during the blend, since the two ends open it differently.
- **Turn**: when the aspect moves from the start's to the target's: during, before or after the blend. It matters only when the aspects differ.
- **Box**: the function that picks the strategy for a pair from their traits.

### Traits

Computed from the projection, never hand-labelled; `ProjectionEntry` holds the recorded ones.

- **Raw**: the function from longitude and latitude to the plane, before scale, rotation and clip.
- **Aspect**: the rotation a projection is designed to be seen at (cartography's word: polar, equatorial, oblique).
- **Clip**: where a projection opens the sphere: the antimeridian, a **rim** (a circle round a center), or **seams** (the edges of a net or of lobes).
- **Limited**: a raw that is only valid inside a limit or on its front side, with the edges it meets there.
- **Family**: the catalog's grouping; a label for people, so the box never reads it.
- **Aspect ratio**: width over height of the drawn sphere; not recorded yet.

### Artifacts

What a person sees go wrong. Each one gets a detector that agrees with the eye before the box trusts it. A quote is the user's own words; an entry without one is the bench's word for something he saw under another name.

- **End jump**: the picture changes visibly between an end and the frame a hair inside it (t = 0 to 0.00001, 0.99999 to 1). "That .999 to 1 jump is extremely detectable as a human"; "that random jump from 0 to 0.001".
  - **Stroke shift**, **graticule segment**: its faint forms, a line nudged or a graticule piece moved or gone. "The only two I'm seeing anything happening is 'strok shift' and 'graticule segment'. theyre subtle but there."
- **Refit**: an end jump where the whole map rescales or shifts.
- **Pop**: a stroke or region that jumps between two neighboring frames mid-blend.
- **Tear**: neighboring points on the sphere land far apart with no cut there to explain it. "See which ones transition cleanly and which ones tear."
- **Fold**: part of the map turns over onto itself. "Where it fails: tears, folds, a wedge."
- **Wedge**: a notch cut out of the map, where a conic's apex opens. "Tears, folds, a wedge."
- **Overlap**: two parts of the sphere draw on the same place, one sliding over or under the other.
- **Open fill**: a land or sphere outline left open, which fills shut with a straight chord.
- **Stray line**: a stroke that follows no feature of either end; at one end it is the line that jumps in and out. "A horizontal line jumps in and out. Right in the middle of the map."
- **Vanishing line**: a stroke that appears or disappears part-way through; the same sighting as a stray line seen across frames.

## Principles

- Pure until the math forces an opinion: no timing curve, placement or strategy preference a host can't set or override.
- d3-native: every frame is a real d3 projection (raw, preclip, postclip), so `geoPath`, d3-geo-polygon and anything else that streams geometry draws it unchanged. Speed comes from a prepared drawing beside the projection, never instead of it.
- One engine, any front-end: function, hook, component and Manim animation wrap the same pure core; a front-end that needs new logic means the seam is in the wrong place.
- Any pair, cold: the engine never assumes the next target is known ahead, so a random or clicked target works as well as a scripted one. A host that does know ahead can say so and get it sooner.
- The host sets the target; the engine owns getting there: the strategy, the pair, the preparing. A host may name a strategy, never has to.

## Archetypes

Reference cases, never design targets: each is served by the one engine and a few host lines, never by special-case code.

| Archetype       | What differs                                                                 | Likely shape                                                           |
| --------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Shuffle         | A random new target every 1-2 s; the host only sets it                       | Hook given the target; each transition prepares as it starts           |
| Picker panel    | A button per projection; the current one highlighted, a click goes there     | Same hook, target from a click                                         |
| Playlist        | A looping list the host orders and edits                                     | Same hook stepping the list; the next pair is known a transition early |
| Lab             | Pick both ends, scrub or play t, drag the view mid-transition, show failures | Prepared blend at any t and view; failure overlay from its projection  |
| Survey          | Every from × to at one t, as small multiples                                 | One still each, drawn straight through the projection                  |
| Scrubbed        | t from a slider, scroll or pointer; Manim stage and play                     | Pure t → frame; the host owns the clock and easing                     |
| Scroll dock     | A route globe flattens and docks as the page scrolls (itinerary)             | Scrubbed with one fixed pair, prepared on mount                        |
| Overlays        | Markers, routes and flight paths ride the moving map                         | Points and lines stream through the same projection                    |
| Live dashboard  | Data changes while the map moves                                             | A changed layer prepares alone; the pair's pieces stay                 |
| Agent and bench | No UI; checks frames, failures and timings                                   | CLI verb with deterministic output                                     |

## View

- A view the person changed is kept through every transition.
- A non-interactive animation may use each projection's designed placement instead.

## Consumer forms

- Function: `interpolateProjection(from, to)` → `(t) => projection`, shaped like a d3-interpolate interpolator.
- Prepared drawing: the blend draws a shape at any t from points traced once; the one call beyond d3, since d3 never tells a projection which shape it streams.
- Hook: given the target, returns the frame to draw now; mocked as the pen's Shuffle tab.
- Component: a GeoMap prop taking the target projection.
- Manim: an animation whose `style(t)` draws the frame, Manim's clock and easing driving t.

## Preparing

- Per pair, when a transition starts: which part of the sphere goes where, then each shape's points traced once over all t, so a frame is a weighted sum and a fold.
- Lazy, keyed by shape and owned by the blend: dropped with its transition, and nothing prepares for a pair no one asked for.
- A view change cuts and traces again; the pair's pieces stay, since the view turns both ends alike.

## Later

- **Open:** how the box decides (measure candidates, read traits, or both), settled once its picks are right.
- **Open:** a target set mid-transition: start a new transition from the hybrid frame showing, or queue with the latest winning (the mock queues).
- **Open:** hiding the prepare: spread it over the turn phase, run it in a worker (traced points are transferable typed arrays), or prepare a transition early when the host knows the next target.
- **Open:** inputs beyond the catalog: a d3 projection hides its raw function, so a bare `geoMollweide()` can't be interpolated; take a raw function and its clip, or a catalog entry.
- **Open:** a standalone `d3-interpolate-projection` package beside the @trenaryja/ui home.
