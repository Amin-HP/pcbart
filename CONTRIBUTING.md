# Contributing to PCB Art

Thanks for wanting to help! Bug reports, board photos, new textures, fab and KiCad feedback and
code are all welcome.

## Reporting a problem

Open an issue and, if you can, attach the `.pcbart.json` from **Save project**: it contains the
image and every setting, so the exact board can be generated again. For a manufacturing problem,
say which export and which fab or tool, with its error message or a screenshot of its viewer.

## Setting up

```sh
npm install
npm run dev      # http://localhost:5173
npm run check    # headless DRC-style regression check (~5 s)
```

Node.js 20.19+ or 22.12+. There is nothing else to install.

## Before you open a pull request

1. **Run `npm run check`** after any change in `src/gen`, `src/geom`, `src/board` or
   `src/export`. It must end with *All boards keep clearance…*. CI runs it too.
2. **Look at the result.** Boards are judged visually: include a screenshot or two of what your
   change looks like.
3. **Test UI changes in `npm run dev`, not only in the build**: the bundled build can hide
   ordering mistakes that stop the dev server's app from starting.
4. If the change shows in the README's pictures, run `npm run docs:images` (dev server running,
   Chrome installed) and commit the updated files in `docs/images/`.

For anything big (a new pipeline step, a new export format, UI restructuring), please open an
issue first to talk about the approach.

## Conventions

- Plain JavaScript ES modules, no framework, no TypeScript. Keep dependencies to `clipper-lib`
  and `three`.
- Geometry is in **millimetres, Y down** (like KiCad). Clipper works in integer µm (`toClip` /
  `fromClip` in `src/geom/clip.js`).
- Traces are **octilinear** (0°/45°/90°); offsets use mitred joins unless smoothing is intended.
- Every random choice goes through the seeded `mulberry32`, so a seed reproduces a board.
- The generator never draws; renderers and exporters only read the board model
  ([src/board/model.md](src/board/model.md)). New output formats go in `src/export/`.
- Old project files must keep opening with the same boards: new parameters need defaults in
  `src/params.js`, and changes to generation should leave existing settings' boards unchanged
  where possible.
- A short header comment per module and a "why" comment on non-obvious steps; match the existing
  style.

## The invariants

Unconnected copper keeps the clearance on every layer, nothing leaves the board outline, copper
keeps 0.3 mm from the edge, and every piece of copper has a net. Each rule in the generator
exists because a simpler version once produced shorts. [CLAUDE.md](CLAUDE.md) lists them with
the reasons, along with the architecture and fab limits: read its *Invariants* section before
changing the generator.

### Adding a texture

Add it to `STYLE_GROUPS` and `STYLE_COLORS` in `src/params.js`, a case in `src/gen/generate.js`,
a generator in `src/gen/textures.js` if needed, a case in `scripts/check.mjs`, and a tile in
`TEXTURES` in `scripts/docs-images.mjs`.

## License

By contributing you agree that your contributions are licensed under the [MIT License](LICENSE).
