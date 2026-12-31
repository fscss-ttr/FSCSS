# assets/scripts

Registry and related scripts for the FSCSS libraries list.

The main file is **`libs.json`**. It feeds discovery at [fscss.devtem.org/libraries](https://fscss.devtem.org/libraries).

---

## libs.json

```json
{
  "remotes": [
    "https://github.com/owner/repo",
    ...
  ]
}
```

Each entry is a public GitHub repository URL that contains an FSCSS library.

### Rules for PRs that only update the registry

- **Edit only** `assets/scripts/libs.json`.
- Do **not** change `xf/styles/` or other paths in the same PR.
- Named-import placement under `xf/styles/` is a separate.

Mixing registry and style-file changes triggers the validation warning:

> Registry submissions should only edit assets/scripts/libs.json.

---

## Adding a library (registry)

1. Make sure the target repo is **public**.
2. Prefer a root `package.json` with the fields expected by the modules guide (name, version, description, extension `"fscss"`, `fscss_version`, `file.remote`, etc.).
3. Open the editor:  
   [https://github.com/fscss-ttr/FSCSS/edit/main/assets/scripts/libs.json](https://github.com/fscss-ttr/FSCSS/edit/main/assets/scripts/libs.json)
4. Append your repository URL to the `"remotes"` array.
5. Put a comma after the previous entry. **No trailing comma** after the last item.
6. Propose the change and open a Pull Request against `main`.

Full walkthrough: [Submit Guide](https://fscss.devtem.org/submit-guide.html)

Package / module schema: [Modules Guide](https://fscss.devtem.org/modules-guide)

---

## What the automated check looks for

- Repository is public
- Library id is unique
- Registry JSON is valid
- xfcmd enable script dry-run (when present)
- No unrelated files in a pure registry PR

Warnings you may see:

- Compiler / `fscss_version` mismatch
- Extra files changed outside `libs.json`

These do not always block merge, but maintainers review every submission.

---

## Named imports (`xf/styles/`)

Putting a file under `xf/styles/` so that:

```fscss
@import((*) from my-lib)
```

works is **not** part of a normal registry PR. Request it separately or via issue/discussion after the library is listed, or wait for maintainers.

See also the README in [xf/styles/](../../xf/styles) for file naming, versioning (`@v…`), and comment style.

---

## Related docs

- [CONTRIBUTING.md](../../CONTRIBUTING.md) — full contribution process
- [SECURITY.md](../../SECURITY.md) — private vulnerability reporting
- [CODE_OF_CONDUCT.md](../../CODE_OF_CONDUCT.md)
- [xfcmds guide](https://fscss.devtem.org/xfcmds-guide)
- [Submit guide](https://fscss.devtem.org/submit-guide.html)

---

## Quick checklist (registry-only PR)

- [ ] Only `assets/scripts/libs.json` is modified
- [ ] New URL is public and points at an FSCSS library
- [ ] JSON stays valid (commas correct, no trailing comma)
- [ ] Library id does not collide with an existing entry
- [ ] Root CONTRIBUTING / SECURITY / Code of Conduct reviewed
