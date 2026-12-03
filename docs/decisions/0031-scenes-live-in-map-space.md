# 0031. A scene's agents and effects live in map space

- Date: 2026-12-01
- Status: Accepted (amends 0029)

## Context
The scenes (ADR 0029) drew their agents and effects in CSS px: a plane, a
boat, a mower, a ray, a trail or a click's answer kept one size on screen
while the map zoomed under it, and a path laid across the window at one zoom
was crossed at the same on-screen speed at every zoom. Zoomed in, the topics
grew and the agents did not; zoomed out, a plane was as big as a whole region.
The owner asked for them to keep their size on the map, like the topics, with
only the extremes clamped, in the shared runtime for every scene, at 60 fps.

## Decision
**The scene sees the camera of the map's default zoom.** `SceneRuntime` keeps
the map's own camera and, each frame, a scene camera (`api.cam`, every
`SceneView`): the scale the map opens at (`home`, the fit of every region with
`GraphCanvas`'s margins), centred where the map's camera is. A scene's pixel
is `zoom` CSS px on screen, the zoom from the default one clamped to
`ZOOM_MIN`..`ZOOM_MAX` (0.4..3). The runtime draws the back, under and top
layers through one transform (scale `zoom`, offset to the scene camera's
origin), so every size, speed, trail spacing, margin and planner cell a scene
states in pixels is a map distance, and every position still lands exactly
where the map draws it (the clamp changes sizes only, never places).

**Its window reaches the screen's edges.** The scene camera's window is the
default view's around the map's centre, or the real window when that is wider
(zoomed out), at most 2.5 windows across in scene px (which bounds what a
planner scans): a new fly-by still comes in from beyond the screen's edge at
any zoom; zoomed in, it crosses faster, as the map moves faster.

**The ground's effects follow.** `uFxScale` (scene px per map unit) replaces
`uScale` in the shaders' effects: the click answers, Pencil space's satellite
light, Dark mirrors' ray on the glass. The ground's own texture, lines and
grain keep `uScale`. The pixel ratio a scene sees steps by √2 with the zoom,
so sprites made per pixel ratio stay sharp and are not made again each frame
of a zoom. Names stay screen-sized: their boxes reach a scene in its pixels,
and `washLabels` draws the washes in CSS px.

## Alternatives considered
- Each scene multiplies its own sizes by a zoom factor: six scenes and
  hundreds of pixel numbers to keep in step, and any one missed stays on screen.
- The window always the default view's: zoomed out, a fly-by would appear and
  vanish in the middle of the screen.

## Consequences
- Scenes need no change to keep this: a scene states sizes and speeds in px
  at the default zoom; `api.cam.screen` gives the real window for a shader's
  `css` coordinates (Dark mirrors' `uView`), `api.cam.zoom` the factor.
- At the clamps an agent's body stops growing or shrinking while its path,
  trail and place keep following the map.
- Things a scene places on the map stay put as the view moves: Dark mirrors'
  panes are checked against the names once, on the opening view, and after
  that only land a dragged region brings makes one step aside.
- The test hook reports `zoom` and the scene camera, and `toCss(x, y)` gives a
  map point's place on screen.
