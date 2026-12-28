# Development

The client is `web/index.html`, `web/styles.css`, and native ES modules in `web/js/`, with no build step. The server, `server/server.mjs`, has no dependencies. [AGENTS.md](../AGENTS.md) explains how the pieces fit together and lists the traps; the details are in [agents/](../agents/), one file per area.

## Live reload

```sh
npm run dev
```

Editing `web/` or restarting the server shows an "Update ready · Reload" toast in open pages instead of reloading them automatically, so your reading spot isn't interrupted. Clicking **Reload** flushes reading spots and pending saves before refreshing.

## Tests

```sh
npm install                              # local copies of the CDN libraries, for the tests
pip install -r tests/requirements.txt && python -m playwright install chromium
npm test                                 # or: python3 tests/run_all.py canvas
npm run lint                             # ESLint over the client, server, demo build and tour
```

`tests/test_server.py` (and the tests built on it) runs the server against fake stand-ins for Claude Code, the Anthropic API, OpenAI and Gemini (`tests/fakes/`), so it needs none of them. The other tests drive the UI from the file directly, with the CDN libraries served from `node_modules`. A few run plain Node unit tests instead: the storage and link fetching (`tests/server_unit.mjs`), the client's pure modules (`client_modules_unit.mjs`, `context_unit.mjs`) and randomized checks of the thread operations and merging (`threads_prop.mjs`, `merge_prop.mjs`). Three more guard against drift: `test_search_parity.py` (the server's search and the browser's give the same results), `test_contract.py` (the server, the demo and the tests' fake answer `/api/*` alike) and `test_docs_drift.py` (every setting, test file and route the docs mention exists, with the right defaults). Screenshots and logs land in `tests/.artifacts/`. The test files run side by side (`-j N` to choose how many, `-j 1` for one at a time; `--shard K/N` runs one slice of them). Set `CHROME_PATH` to use your own Chrome, or `DIGRESS_BROWSER=webkit` (after `python -m playwright install webkit`) to run everything in Safari's engine.

GitHub Actions runs the lint and the same tests on every push and pull request, in Chromium and WebKit, each split into four shards (`.github/workflows/tests.yml`); a failed run keeps `tests/.artifacts/` for a week. More on writing tests, and on how WebKit differs, is in [agents/testing.md](../agents/testing.md).

## The demo site

```sh
node demo/build.mjs                      # builds _site/: the real page plus an in-browser stand-in for the server
python3 -m http.server -d _site 8000     # then open http://localhost:8000
.venv/bin/python demo/make_sample.py     # remake the sample PDF and conversation (after changing either)
```

After Tests passes on main, `.github/workflows/demo.yml` builds it and publishes it to Cloudflare Workers (<https://digress.neejweej.workers.dev/>; the old GitHub Pages address only redirects there), so the demo always matches the code. Without a model, the sample reading's suggested questions get replies written in `demo/replies.js`, and anything else gets the closest passages of the document; a visitor can also connect their own Gemini API key, which the browser uses directly. `tests/test_demo.py` checks it.

### The walkthrough

Open `/tour.html` on the local static server above, or [the tour](https://digress.neejweej.workers.dev/tour) on the published site. The page shares the app’s Appearance menu, stylesheet, fonts and sandboxed Wiki viewer. Tour selections last until reload. Its screenshots follow light and dark mode, and PDF looks apply to the printed pages within each reading screenshot. The walkthrough never starts the app or reads saved conversations or settings. Both sunset buttons open a new tab at the built-in branch using the regular conversation address.

The build generates both `sky.digress` and the sky conversation in the demo's built `seed.json` from one example. Keep its conversation, branch and reply IDs stable for links. Its content hash lets existing browsers pick up a revised example without reinstalling the PDF and HTTPS samples. The checked-in `demo/seed.json` stays the output of `demo/make_sample.py`, which starts from an empty seed.

Edit the titles and steps in `demo/tour/chapters.mjs`. They appear both on the site and in the example's Wiki. The conversation comes from `demo/tour/sample.mjs` and the interactive Wiki page from `demo/tour/sky.html`. The sample and Demo replies both import the first answer and sunset diagram from `demo/tour/answers.js`. Add a matching action and check in `demo/tour/capture.py` for each new frame. Pass a Playwright locator to `shot` to highlight a control. Pass `pdf=True` for screenshots with a PDF pane. The recorder saves only the position and size of the highlighted control and visible pages in `demo/tour/frames/focus.json`.

```sh
uv pip install --python .venv/bin/python pillow   # only needed to write images
.venv/bin/python demo/tour/capture.py --write
.venv/bin/python tests/run_all.py demo tour
```

Capture uses the real demo with a fresh browser profile and a local build. Requests outside the build fail. Keep all example content synthetic. Review every light and dark frame for legibility and private details before publishing. The recorder exports only lossless WebP pixels. Tests check the files for metadata and replay the actions in both browser engines in CI. They don't compare pixels or regenerate images. Recapture and review when the UI changes.

## README screenshots and GIF

```sh
pip install pillow                       # for the GIF
python3 docs/media/make_media.py
```

This rewrites `docs/media/columns.png`, `document.png`, `canvas.png` and `branching.gif`. It starts its own server on a free port with a throwaway data folder and a stand-in for the Claude Code CLI that streams canned replies (about attention in transformers), prints a small PDF of lecture notes with Chromium, and drives the app with Playwright at 1400×850. It doesn't call any model or touch your `data/`.

## The film

```sh
pip install numpy pillow imageio-ffmpeg  # imageio-ffmpeg brings its own ffmpeg
python3 docs/media/film/make_film.py      # about 3 minutes
```

This rebuilds `docs/media/film/digress-film.mp4` (about 30 seconds, 1080p, H.264 High + AAC, under 5 MB so it fits GitHub's upload limit) and its `poster.png`, the same way: its own server, a fake model, the real app captured with Playwright. Title cards are `docs/media/film/cards.html`; the music is synthesized in the script, nothing sampled. `--keep DIR` keeps the recordings so you can re-edit without recapturing (see the script's header). Fonts come from Google Fonts, so build it online. GitHub's file viewer doesn't play videos (an `.mp4` in the repo only offers a download), so for a player in the README, drag the new file into GitHub's web editor for README.md once and use the `https://github.com/user-attachments/assets/…` URL it inserts.

## Comparing prompt changes

`evals/` holds a small set of questions for checking a change to the prompts (`web/prompts.js`) against a real model: a mistaken premise, a quick fact, a beginner's question, an analogy, something the model can't know exactly, side branches, a branch the model can't see, and a document that's wrong. Each is sent with the prompts from a git ref and with your working copy, and the answers are written side by side to `evals/out/`:

```sh
node evals/prompt_eval.mjs --model gpt-6.2-astra                 # HEAD vs your working copy
node evals/prompt_eval.mjs --model claude-opus-5-5 --before main --only unseen-branch,doc-wrong
```

It needs the Digress server running (`--base`, default `http://localhost:8788`) and uses your real model connection, so it costs real usage: the tests and CI never run it. Nothing is scored; each case says what to look for.

Run `node evals/prompt_eval.mjs --activity --model gpt-6.2-sol` to compare follow-ups through the current production context builder with saved reply activity omitted and included. Both arms use the same prompts and fixtures. For the available-PDF case, run with the test virtualenv active (or set `PYTHON=.venv/bin/python`) and serve the working copy at `--base`. Chromium generates a synthetic PDF and opens it in an isolated browser store. Real model requests can call the reader’s document tools. The report records tool inputs and returned part types. Historical web references can be retrieved by the source-list tool. Web search stays off. The deterministic context tests use the same conversations. See the [first paired run](../evals/results/reply-activity.md) and [rerun with PDF tools](../evals/results/reply-activity-tools.md).

Use `node evals/prompt_eval.mjs --sources --model gpt-6.2-sol` to compare the inline implementation from git commit `1e0acd8` with the working copy’s lookup implementation. Both receive the same saved conversation. The baseline loads its production builder and prompts from git; the new arm runs the tool through the local server. The report records calls, selected handles and the size of the serialized initial messages. This size excludes system text, tool definitions and tool results. Pass `--before <git ref>` to choose another baseline. The [paired lookup eval](../evals/results/source-lookup.md) records results against both inline references and main before the feature.

### Configuring sharing

Set `DIGRESS_PUBLIC_URL` in the server’s `.env` to the public viewer URL, including its base path and trailing slash. The default is the Digress demo. This one setting controls both **Use public Digress link** and hosted links.

To enable hosted uploads, set `DIGRESS_SHARE_UPLOAD_URL` to the HTTPS upload endpoint and `DIGRESS_SHARE_UPLOAD_SECRET` to its bearer credential. Restart Digress. A sender needs HTTPS or localhost for browser encryption. With either upload setting absent, file export and self-contained links work independently.

For a sharing-enabled deployment, build the site with `node demo/build.mjs _site`, copy `demo/wrangler.shares.example.jsonc` to an ignored file alongside it, and fill in the Worker name and KV namespace ID. Use that file with `wrangler secret put UPLOAD_SECRET --config <file>` and `wrangler deploy --config <file>`. Use the same random upload secret on the private server. For the demo workflow, set the repository variable `DIGRESS_SHARE_KV_ID` to the namespace ID. Set `UPLOAD_SECRET` directly on the Worker once, and update it there when rotating the matching homelab credential. The deployment job configures the KV binding. The Worker accepts authenticated binary POSTs at `/shares`, limits each upload to 15 MiB, and expires it after 30 days. Static assets and the public demo do not offer uploads. KV is eventually consistent, so a newly created link can take a moment to open from another location.

Other hosts can implement the same contract. Accept an authenticated POST of opaque bytes and return JSON with a random 32-character lowercase hexadecimal `id` and an `expires` Unix timestamp in milliseconds. Serve public encrypted bytes at `shares/<id>` relative to the viewer, with `X-Share-Expires` in milliseconds and `Cache-Control: no-store`. Return 404 for unavailable snapshots. The public viewer never needs the upload credential.
