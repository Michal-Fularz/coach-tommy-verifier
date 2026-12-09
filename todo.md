# Todo

Deferred — future options, not needed:

- [ ] Consider moving tiles from the `coach-tommy-tiles` repo to GitHub
  Release assets (option B): a deploy workflow downloads the tiles zip from
  a Release and assembles the site. Removes tiles from git entirely
  (releases don't count toward repo size), at the cost of a small
  create/update step for the artifact.
- [ ] Remove `tiles/` from this repo's git history once the tiles repo is
  the only source (history rewrite, e.g. `git filter-repo`) to reclaim the
  ~115 MB still stored in past commits.
