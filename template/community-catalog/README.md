# A community catalog for Lightair

A list of Lightair packages you choose, signed with your own key and served free by GitHub Pages.
People add it in Lightair (Settings › Plugins › Catalogs) and install from it like from Lightair's
own catalog; the app shows "From <your catalog>, not checked by Lightair".

## Set it up

1. Make a repository from this template (public, so GitHub Pages can serve it).
2. Install `lightair-pack` (from lightair-core) and make the catalog and its key:

   ```sh
   lightair-pack catalog init catalog --name "My catalog" --key catalog-key.json
   ```

   It prints the key's fingerprint: put it in this README, so people can check what the app shows
   them. Commit the `catalog/` folder. **Never commit `catalog-key.json`.**
3. Add the key's contents as the repository secret `CATALOG_KEY` (Settings › Secrets and
   variables › Actions), then keep the file somewhere safe offline.
4. Settings › Pages › Source: **GitHub Actions**.
5. List releases in `packages.txt`, one per line (`owner/repo@tag`), and push. The workflow adds
   them, signs the catalog, and publishes it at `https://<owner>.github.io/<repository>/`. It signs
   again every day, so the catalog never looks out of date.

Share `lightair://catalog?url=https://<owner>.github.io/<repository>/` to let people add it in one
click.

## Checking packages before listing them

The same checks as Lightair's catalog can run here, free, by calling the reusable workflow:

```yaml
jobs:
  check:
    uses: Lightair-Project/lightair-checks/.github/workflows/check.yml@main
    with:
      id: io.github.you.pack
      version: 1.0.0
      tier: "1"
      files: '[{"platform":"any","url":"https://github.com/you/pack/releases/download/v1.0.0/pack-1.0.0.airpkg","size":12345}]'
      runners: linux
      any_host: false
```

Its results are the `result-*` artifacts of the run.

## Removing a package

```sh
lightair-pack catalog revoke catalog --key catalog-key.json --id <id> --reason "<why>"
```

Every app that added your catalog switches that package off.
