# xf/styles

Named-import path for FSCSS libraries.

Files here are resolved by the compiler for short imports such as:

```css
@import((*) from parrot)
@import((
 st-chart,
 st-spider-fill
 ) from st-core@v2)
```

Full registry listing and discovery still go through `assets/scripts/libs.json` and the public submit process. See the root [CONTRIBUTING.md](../../CONTRIBUTING.md).

Before contributing, read:

- [CONTRIBUTING.md](../../CONTRIBUTING.md)
- [SECURITY.md](../../SECURITY.md)
- [CODE_OF_CONDUCT.md](../../CODE_OF_CONDUCT.md)

---

## Adding a library

1. Prefer a clear, short filename: `my-lib.fscss`.
2. Keep the entry file self-contained or import only what it needs.
3. Use a consistent mixin prefix (e.g. `@my-`, `@flex-`).
4. Open a PR that places the file in this folder.
5. Maintainers decide named-import registration; open an issue or discussion if you want it.

For public discovery (libraries page), also add the repository URL to `assets/scripts/libs.json` as described in CONTRIBUTING.

---

## Updating a library

- Edit the existing file in place when the change is backward-compatible.
- For a new major or intentional version bump, add a versioned file (see Versioning below).
- Keep the unversioned name as the current recommended entry when appropriate.
- Do not leave broken or half-migrated copies.

---

## Versioning

From now on:

- Use the `@v` form only: `name@v1.2.fscss`, `name@v2.fscss`
- Do **not** use `-v1`, `_v1`, or similar suffixes
- Prefer versions that do not end in `.0.0` (e.g. `@v1.2`, `@v2`, `@v2.1` instead of `@v1.0.0`)

Examples already in this tree:

- `st-core@1.0.0.fscss` (legacy)
- `st-core@v2.fscss` (modern, recommended)

When adding a new versioned file, keep the older one only if consumers still need it.

---

## File style

- Prefer clear, readable code over heavy commenting.
- Use `/* comment */` only when the intent is non-obvious.
- Avoid header banners, section dividers, and repeated explanatory blocks that consumers will see in source or diffs.
- No unsafe constructs (`eval`, dynamic `Function`, etc.). See SECURITY.md.

---

## Quick checklist

- [ ] Filename is short and matches the library identity
- [ ] Version uses `@v…` (no `-v` / `_v`, avoid trailing `.0.0`)
- [ ] Comments are minimal and only where needed
- [ ] Mixin prefix is consistent
- [ ] PR is focused (one library concern)
- [ ] Root CONTRIBUTING / SECURITY / Code of Conduct reviewed
 
