# wahab-debug.github.io

Source for my portfolio at **https://wahab-debug.github.io/**.

It is a single static page (`index.html`) with its fonts, icon and social preview image in `assets/`. There is no build step and no tracking.

## How it deploys

Every push to `main` runs `.github/workflows/deploy.yml`:

1. Clones the repo (it uses SHA-256 commit hashes, so plain `git` is used instead of `actions/checkout`).
2. Checks that the page and its assets are present.
3. Publishes only `index.html` and `assets/` to GitHub Pages, in a separate deploy job.

Each job has only the permissions it needs, and every action is pinned to a full commit SHA.

## Fonts

Inter, Space Grotesk and JetBrains Mono are served from this site (no third-party font requests). They are licensed under the SIL Open Font License 1.1.
