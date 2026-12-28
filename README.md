# wahab-debug.github.io

Source for my portfolio at **https://wahab-debug.github.io/**.

It is a single static page (`index.html`) with its fonts, icon and social preview image in `assets/`. There is no build step and no tracking.

## How it deploys

Every push to `main` runs `.github/workflows/deploy.yml`:

1. Clones the repo (it uses SHA-256 commit hashes, so plain `git` is used instead of `actions/checkout`).
2. Checks that the page and its assets are present.
3. Publishes only `index.html`, `assets/`, `translate/` and `devops-game/` to GitHub Pages, in a separate deploy job.

Each job has only the permissions it needs, and every action is pinned to a full commit SHA.

## DevOps office game

`devops-game/` is a browser game at **https://wahab-debug.github.io/devops-game/**: tickets arrive in a cartoon office and are solved with real commands on simulated servers. It is plain JavaScript with no build step and no dependencies. Progress is saved in the browser only.

- Run it locally: `python3 -m http.server 8080` in the repo root, then open `http://localhost:8080/devops-game/`.
- Test it: `cd devops-game && node --test`. The tests solve every ticket in several ways and check that half-fixes are refused.
- Tickets live in `devops-game/js/tickets.js`, the simulated servers in `devops-game/js/sim/`.

## Fonts

Inter, Space Grotesk and JetBrains Mono are served from this site (no third-party font requests). They are licensed under the SIL Open Font License 1.1. The game adds Fredoka and Nunito under the same license, in `devops-game/fonts/`.
