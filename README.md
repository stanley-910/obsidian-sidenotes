# Sidenotes

An Obsidian plugin for margin annotations — highlight a span of text, and your
comment on it appears in the margin next to that line, the way a reviewer's note
sits beside a paragraph. Threaded replies, resolve/unresolve, and a side panel
for reading every annotation in a file at once.

The whole point is where the annotations live: **in the note itself**, as
markdown. No sidecar database, no plugin-private store. A comment you leave in
Obsidian is a comment any text tool — including an LLM reading the raw file —
can find and relate back to the exact text it's about.

## How it looks on disk

Annotating `the mitochondria` in a note produces an anchor inline and a footer
block at the end of the file:

```markdown
Cells get their energy from ==the mitochondria==%%sn:1%%, which is why…

%%
sidenotes:
  sn:1:
    - "Check whether this is the 1967 Sagan paper" @1785200000000
    - "> yes, endosymbiosis — cite Margulis" @1785203000000
%%
```

The `==…==` is ordinary Obsidian highlight syntax, so the text still reads as
highlighted anywhere else. `%%sn:1%%` and the footer are markdown comments, so
they render as nothing. In the editor the plugin hides both and draws the card
in the margin instead; the cursor skips over the hidden syntax rather than
walking through it character by character, and the footer is protected from
stray edits.

Replies are entries prefixed with `> `. `resolved: true` under an ID marks a
thread resolved. IDs are sequential per file. The parser and serializer for this
format are the whole of [`src/parser.ts`](src/parser.ts) — 124 lines, no
dependencies, if you want to read or write these from a script.

See [design.md](design.md) for why the format is shaped this way, and what was
rejected (frontmatter, sidecar files, a plugin-private database).

## Commands

| Command | What it does |
| --- | --- |
| Add sidenote to selection | Wraps the selection and opens an empty card to type into |
| Add selection to existing sidenote | Attaches another span to an annotation you pick from a fuzzy list |
| Go to sidenote | Focuses the card for the annotation at the cursor |
| Clear annotation (keep highlight) | Drops the comment thread, leaves `==text==` in place |
| Remove highlight and annotation | Unwraps back to plain text |
| Toggle margin notes visibility | Hides/shows the margin without changing the file |
| Toggle sidenotes panel | Opens/closes the side panel |

Right-clicking a selection also offers **Create sidenote** and **Add to existing
sidenote**.

## Working with the cards

| Gesture | Result |
| --- | --- |
| Hover a card | Highlights the text it points at |
| Hover highlighted text | Focuses its card |
| `Cmd`-click a card | Jumps the cursor to the highlighted text |
| `Cmd`-click highlighted text | Scrolls to the card and opens a reply box |
| Double-click a card | Opens a reply box |
| Middle-click a title | Removes the annotation and all its replies |
| Middle-click a reply | Deletes that one reply |
| Right-click a card | Resolve/unresolve, clear annotation, remove all |

Titles and replies are edited in place and save on blur. Edits go through
targeted CodeMirror transactions rather than rewriting the file, so undo and
redo behave normally. When the viewport is too narrow for cards, they collapse
to thin tabs at the edge.

## Settings

Under **Settings → Community plugins → Sidenotes**:

| Setting | Default | What it does |
| --- | --- | --- |
| Display mode | Margin (inline) | Cards in the editor margin, or only in the side panel |
| Margin position | Right | Which side the cards sit on |
| Show timestamps | on | Time for today's entries, date for older ones |
| Compact mode | off | First comment and a reply count, instead of the full thread |
| Font | Interface font | Text, interface, or monospace for card contents |
| Auto-hide resolved | off | Keeps resolved threads out of the margin and panel |

## Installing manually

Not in the community plugin directory, so install by copy:

1. Grab `main.js`, `manifest.json`, and `styles.css` from a release (or build
   them yourself, below).
2. Put all three in `<your vault>/.obsidian/plugins/sidenotes/`.
3. Reload Obsidian, then enable **Sidenotes** under **Settings → Community
   plugins**.

## Building it yourself

Requires Node 20 or newer.

```bash
npm install
npm run dev          # watch mode, rebuilds main.js on save
npm run build        # type-check, then a minified production main.js
npm run build:vault  # build, then copy the artifacts into a vault
npm run lint         # eslint with eslint-plugin-obsidianmd
```

`main.js` lands at the repo root and is gitignored, per the sample-plugin
convention — releases carry the built file, the repo carries the source.

To develop against a real vault, either let `install-vault.mjs` copy the build
in for you:

```bash
npm run build:vault                        # default vault, hardcoded in the script
VAULT=/path/to/vault npm run install:vault # anywhere else
```

or point esbuild's output straight at the vault and leave it watching:

```bash
OUTFILE="$VAULT/.obsidian/plugins/sidenotes/main.js" npm run dev
```

Either way, use the Hot Reload plugin or reload Obsidian to pick up the build.

### Lint backlog

`npm run build` (type-check + bundle) is clean and gates CI. `npm run lint` is
not clean yet — the plugin predates the eslint setup and reports 69 errors and
78 warnings, mostly unawaited promises in event handlers, inline `style`
assignments that belong in `styles.css`, and a few `as any` casts reaching for
the CodeMirror `EditorView` behind Obsidian's `Editor`. The lint step in CI is
advisory (`continue-on-error`) until that's worked through.

Don't reach for `eslint --fix` on this backlog: the `no-explicit-any` fixer
rewrites `(editor as any).cm` to `(editor as unknown).cm`, and `prefer-create-el`
narrows `HTMLElement` to `Element`, both of which break the type-check. The
findings need working through by hand.

`tsconfig.json` runs `strict` but leaves `noUncheckedIndexedAccess` off; turning
it on surfaces 29 more findings, nearly all unguarded regex-match indexing.

## License

MIT — see [LICENSE](LICENSE).
