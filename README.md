# herres-book

The Herres lookbook: every set from the channel's YouTube playlists, glued onto one disco ball.
Each lit mirror is a video, each playlist is a cluster of mirrors, the rest is glass.

## Run it

```bash
npm install
npm run dev        # http://localhost:5321
npm run build      # type-check + static build into dist/
npm test
```

Node 24 (see `.nvmrc`). The build is fully static. Netlify builds and publishes `dist/` using
the settings in `netlify.toml`.

## Refreshing the playlists

The site is built from a committed snapshot, not from live API calls:

```bash
npm run sync            # needs YT_API_KEY (or API_KEY / apiKey) in the environment or .env
npm run sync -- --tiles # only rebuild the thumbnail atlases from the existing snapshot
```

`sync` pulls every playlist of the channel, drops private and deleted videos, and writes

- `src/data/library.json`: playlists, videos and the atlas layout
- `public/tiles/tiles-{256,128}.webp`: one square thumbnail per video, used as mirror textures

Commit both after a sync. New videos and playlists find their place on the ball automatically.

## Getting around

There are no screens or modes, and no chrome: just the ball, floating. Everything is on it.

| | |
| --- | --- |
| Drag, or two fingers on a trackpad | Spin and tilt it. |
| Mouse wheel / pinch | Move in and out; the mirror under the pointer stays under the pointer. |
| Click / tap a picture | Play its video in the mirror. Again to pause (it stays on screen, in colour), again to carry on. Up to 8 loaded at once, 4 on phones. |
| A name plate's name | Go to that playlist; once there, back out to the whole ball. |
| ▶ on a name plate | Play a random set from that playlist; while it runs the button pauses and resumes it. |
| ▶\| on a name plate | Pause it where it is and start another random set from the same playlist (no repeats until all have played). |
| ⏏ on a name plate | Eject: on to the next playlist round the ball. |
| The box on a name plate | Fills as the playlist's current set plays; click or drag along it to seek. |
| Double-click the room around the ball | Full screen, and back out of it. |
| `←` `→`, `1`–`0` | Go to a playlist from the keyboard. |
| `↑` `↓` + `Enter` | Pick and play a mirror from the keyboard. |
| `Esc` | Unload every video; again to pull back to the whole ball. |

Each playlist's name is a tile in the middle of its cluster, not an overlay. A picture or plate
too small to aim at (the whole-ball view on a phone) flies to its playlist instead. The address
always says where you are: `#/`, `#/neu-techno`, `#/neu-techno/<videoId>`.

## Look

Black and white, flat, coarse. Each mirror is a single grey, pictures are printed with an
ordered dither, a name plate is a black tile with the name in white at its top left, the room
is black with the ball's light as
hard squares on the walls. The only colour on the page is video: a mirror that is playing, or
paused on its last frame.

## How it is put together

```
scripts/sync.mjs        YouTube → snapshot + thumbnail atlases
src/ball/layout.ts      pure geometry: mirror tiling, where each playlist sits (unit tested)
src/ball/Ball.ts        the ball: one instanced draw call, mirror / picture / name-plate shader, picking
src/ball/plate.ts       where the name, buttons and progress bar sit on a name plate (unit tested)
src/scene/Room.ts       the wall squares: the ball's real tiling, projected by the lamps
src/scene/lights.ts     the three white pin spots shared by ball and room
src/scene/Stage.ts      renderer and camera, resolution scaling
src/nav/Navigator.ts    spin / zoom / jump motion, all input, and which mirrors are playing
src/nav/wheel.ts        telling a mouse wheel (zoom) from a trackpad swipe (move) (unit tested)
src/nav/router.ts       the address bar
src/ui/Mirrors.ts       the playing videos, laid onto their mirrors
src/ui/Hud.ts           the label on the mirror under the pointer
```

A few things worth knowing before changing them:

- **Playlist placement is deterministic.** `buildLayout` seeds its own random generator, so the
  ball looks the same on every visit and only changes when the playlists do.
- **Navigation order is spatial.** Playlists are ordered by where they sit around the ball, so
  "next" always turns the ball the same way.
- **Videos are DOM on the ball.** A playing video is a YouTube iframe placed with a perspective
  `matrix3d` computed from the mirror's four projected corners (`src/lib/homography.ts`), cropped
  to the mirror, with pointer events off so the ball stays draggable through it. The embed is
  drawn 1.3× oversize so YouTube's own overlays fall outside the crop.
- **Pausing keeps the player.** A paused video's iframe stays where it is, showing its frame,
  and resumes where it left off.
- **Plate controls are drawn, not DOM.** The play, next, eject and seeker marks are painted by the
  ball's shader from each playlist's state; a click is resolved to a spot on the tile
  (`Ball.hitUv`) and looked up in `plate.ts`. They act on the playlist's most recently started
  set. Below about 54px on screen a plate is only a name: its buttons are too small to press.
- **Progress is polled.** YouTube has no progress event, so `Mirrors` asks each player for its
  time four times a second and the bar coasts in between.
- **Sound needs a gesture.** If the browser refuses to start a video with sound, it starts
  silent and the next tap on that mirror unmutes it.
- **No WebGL2** falls back to a plain list of links, which is also what screen readers get.
