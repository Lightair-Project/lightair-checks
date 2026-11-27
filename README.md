# lightair-checks

The checks a version of a Lightair package goes through before a catalog lists it, as GitHub
Actions workflows anyone can read and reuse.

- **Lightair's catalog** (`packages.lightair.app`) starts `check.yml` for each new version. Its
  runners download the package from the author's GitHub Release, run `lightair-check` (from
  [lightair-core](https://github.com/Lightair-Project/lightair-core)): static checks, the
  headless run, ClamAV and YARA on Linux; the helper inside the app's own sandbox on macOS and
  Windows. A separate report job, on a fresh runner that never runs package code, looks the files
  and hosts up in abuse.ch's databases and sends one report per runner to the catalog, proving
  where it came from with GitHub's OIDC token.
- **Community catalogs** can call the same workflow (`workflow_call`) and read its `result-*`
  artifacts. `template/community-catalog/` is a ready repository for a catalog of your own,
  signed with your key and served by GitHub Pages.

The jobs that download and run package code hold no secrets and no token; inputs reach scripts
only through environment variables. `rules/lightair.yar` holds the known-bad patterns.

## Settings this repository needs

- Repository variable `LIGHTAIR_CORE_REV`: the lightair-core commit `lightair-check` is built from.
- Repository secret `ABUSECH_AUTH_KEY` (optional): a free abuse.ch key for the malware and URL
  databases. Without it, the lookups are skipped with a note.

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or [MIT](LICENSE-MIT) at
your option.
