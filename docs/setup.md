# Setup and configuration

Digress needs Node 22.5 or newer (for built-in `node:sqlite`) and nothing else: the server has no dependencies, so there is no `npm install` step to run it.

Running `npm install --ignore-scripts` once is still worth it if you'll use Digress from a phone or another network: the server then hands the page its libraries (Markdown, math, diagrams, PDFs, search) itself. Without it, the page fetches them from public CDNs (cdn.jsdelivr.net, cdnjs.cloudflare.com), and some networks can't reach those even when they reach your server; search, for one, then won't load. Either way each file is checked against its fingerprint before it runs.

```sh
npm start              # → http://127.0.0.1:8787
```

Settings go in a `.env` file in the repo folder (copy [`.env.example`](../.env.example)) or in the environment. Everything is optional. Restart the server after changing `.env`.

## Model connections

You need at least one. Claude, ChatGPT, Gemini and any OpenAI-compatible API can be connected at once: the model picker lists all their models, grouped by who makes them, and each reply goes to the connection that owns the model you picked.

**Connections** (at the bottom of the model picker's menu) shows each one and whether it's on. API keys (Anthropic, Google Gemini, OpenAI-compatible APIs) can be added and removed there instead of in `.env`: a key is checked with its provider, kept on this computer's Digress server in `data/keys.json` (readable only by the user running it), and never shown or sent back to the browser, only "key ending …1234". A key in `.env` takes precedence and is changed there. The server has no login, so anyone who can reach it (this machine, or your Tailscale devices) can see the providers and add or remove keys, just as they can already use the models through it.

### ChatGPT, with your ChatGPT plan

For ChatGPT Plus or Pro. No API key and no Codex.

```sh
npm run chatgpt -- login       # opens the browser; --no-browser just prints the link
npm run chatgpt -- status      # connected or not (never prints tokens)
npm run chatgpt -- logout      # revokes the sign-in and forgets the tokens
```

How it works:

- It uses OpenAI's [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source) for open-source, locally hosted apps. On first sign-in Digress registers as its own app, then calls the public Responses API with `store: false`, so OpenAI doesn't keep the conversation as a stored response.
- Usage counts against your plan. You can cap how much Digress may use at [chatgpt.com/settings/usage](https://chatgpt.com/settings/usage).
- The models listed are the ones your account offers. They appear in the picker right after you sign in; no restart is needed.
- The model gets no tools at all, or, only when you turn **Web** on, OpenAI's hosted web search. Digress has no code that runs a tool call.
- The sign-in is saved in `~/.config/digress/chatgpt.json`, readable only by you, outside the data folder. Change the place with `CHATGPT_AUTH_FILE`.
- The server logs each reply's cached input tokens, so you can see the prompt cache working.

The login waits for OpenAI to redirect your browser to `http://127.0.0.1:1457/auth/callback` (change the port with `CHATGPT_LOGIN_PORT`). When signing in on a remote machine, forward that port first:

```sh
ssh -N -L 1457:127.0.0.1:1457 <server>      # on your laptop, then run the login on the server
```

### Claude, with your Claude subscription (Claude Code)

For Claude Pro or Max. Digress runs the [Claude Code](https://docs.claude.com/en/docs/claude-code) CLI non-interactively (`claude -p`), signed in with your Claude account.

```sh
npm install -g @anthropic-ai/claude-code   # or: curl -fsSL https://claude.ai/install.sh | bash
claude                                      # once, to sign in; then /exit
npm start
```

- If `claude` isn't on the server's `PATH`, set `CLAUDE_BIN` to its full path. The server looks for the CLI once, so restart it after installing.
- On a headless machine, `claude setup-token` prints a long-lived token. Put it in `.env` as `CLAUDE_CODE_OAUTH_TOKEN=...`.
- Each reply starts a fresh run in an empty temporary folder, with tools off (only `WebSearch` when you turn **Web** on) and none of your own Claude Code setup loaded: no MCP servers, hooks, `CLAUDE.md` or skills. Earlier turns are sent as part of the prompt, so the first reply can take a second or two longer than over the API.
- Usage counts against your plan's limits, as Claude Code does.
- This is for **your own use**. Anthropic's terms don't allow routing other people's requests through your subscription, so don't share a subscription-backed Digress with anyone else. Use an API key for that.

### Claude, with an Anthropic API key

```sh
echo 'ANTHROPIC_API_KEY=sk-ant-...' >> .env
```

The API path streams directly, caches the system prompt (handy for long PDFs) and lists every model your key can use. When a key is set it is used for Claude instead of the CLI, unless you set `LLM_PROVIDER=claude-code`.

### Google Gemini, with an API key

Make a key at [aistudio.google.com/apikey](https://aistudio.google.com/apikey). A key made there works as it is; restricting it to the Gemini API (**Restrict to Gemini API only**) is good practice. A key made in the Google Cloud console has to be restricted to the Gemini API, or Google refuses it. Add it in **Connections**, or:

```sh
echo 'GEMINI_API_KEY=...' >> .env
```

Gemini models appear under **Google** in the picker. Replies stream, the document tools work as with the others, and **Web** uses Google Search. Effort becomes Gemini's thinking level. The key goes to Google in a request header, never in the address.

Before using a free key, know Google's terms ([Gemini API Additional Terms](https://aistudio.google.com/docs/terms)):

- **Free-tier ("unpaid") use:** Google uses what you send and what comes back to improve its products, and people may read it (after it's disconnected from your account). Don't send anything sensitive, confidential or personal. Paid use isn't used that way. In the EEA, Switzerland and the UK, the paid terms apply to free use too.
- **Web search isn't available on the free tier.** Google answers a free key's search with a plain "quota exceeded" (nothing about search), so with Web on Digress says that's the likely reason: turn Web off for Gemini, or use a paid key.
- **Free-tier limits are low** (a few requests a minute, and a daily cap, per project). A question where the model reads a long document makes several requests, so it can hit them; Digress says so plainly when it does.
- **You must be 18 or older** to use the Gemini API.

Gemini only sees what you use it for: the conversation (and branch) you picked it in, the same as any model. Nothing else goes to it unless you choose it, for example as the ☆ default or as **Describe it instead**'s model.

### OpenAI-compatible API (Chat Completions)

For services that speak the standard streaming OpenAI Chat Completions API (`/v1/chat/completions` and `/v1/models`), such as OpenAI, OpenRouter, DeepSeek, Ollama, LM Studio, a relay of your own, or a subscription gateway that exposes that API. Open **Connections** (at the bottom of the model picker's menu) and fill in the **OpenAI-compatible API** row:

1. **Base URL** — the `/v1` base of the service, without `/models` or `/chat/completions` (for example `https://api.openai.com/v1`, `https://openrouter.ai/api/v1`, or `http://localhost:11434/v1` for Ollama). Only `https://` is allowed for remote addresses; `http://` is allowed for localhost.
2. **Extra model names** (optional) — comma-separated model IDs to add to or use instead of the service's `/v1/models` list. Useful when a relay has no model directory or offers models it doesn't list.
3. **API key** — checked with the service before it is saved together with the Base URL in `data/keys.json` (0600). Changing the Base URL requires re-entering the key, so a saved key is never sent to a different endpoint; extra model names can be edited without it. Tick **No API key (localhost)** for local servers like Ollama or LM Studio that don't require authentication — no `Authorization` header is sent and no key is stored.

Models from `/v1/models` (chat models only) plus any extra names you entered appear in the **OpenAI-compatible** group in the picker at once. For a headless server or automated setup, `.env` can supply `OPENAI_COMPAT_BASE_URL` and `OPENAI_COMPAT_API_KEY` as a pair: those take precedence and are read-only in Connections, and an `.env` base URL without its matching key disables the connection rather than inheriting a key from Connections. Set `LLM_PROVIDER=openai-compat` if you want one of these models as the default.

- Requests carry `Authorization: Bearer <key>` (omitted for keyless localhost), Digress's own `user-agent`, and a stable `x-session-id` per conversation for routing and prompt caching. You don't need to configure headers.
- Models from this connection get an internal `compat:` prefix so an upstream model named like another provider's model (say `gpt-4o` or `claude-3-5-sonnet`) can never be routed to the wrong connection; the prefix is removed only when the request is sent.
- Document tools work through standard function calling, with `view_page` images sent in a following user message rather than inside a tool result. `stream_options: { include_usage: true }` is requested for token counts (dropped automatically if the service rejects it), and `reasoning_effort` is sent when you pick an effort and dropped if the service rejects it.
- **Web** search is off for this connection: Chat Completions has no single standard for hosted search, so turning Web on while another provider is connected does not add search text to questions asked of a compat model.
- Chat Completions is a common wire format, not a guarantee that every feature behaves identically everywhere. For example, DeepSeek's thinking mode expects `reasoning_content` to be passed back on tool continuations, which this adapter does not do; check your service's documentation for provider-specific behavior.

### Which model is the default

Each thread keeps the model and effort it started with: main's first question saves the actual model for the conversation (even when the picker said Default), and a branch's first question saves its own. A branch that hasn't asked anything yet uses the model of the thread it came from. The picker shows and changes the model of the thread you're in (the pane you last clicked, typed in or scrolled; on the canvas, the selected card), so opening a conversation again, after a reload or on another device, puts it back to that thread's model. Changing the picker or the effort changes only that thread's, from then on. A new conversation starts at Default. If a thread's model isn't available here (say you signed out of ChatGPT, or the conversation came from someone else's `.digress` file), it says so and uses the newest model of the same kind (another Opus for an Opus), else one of the same family (Claude or ChatGPT), else the default, until it's available again, without forgetting it. Web search is never kept: it's off until you turn it on.

The ☆ changes what a new conversation starts with. Pick a model and click the ☆ beside the picker, and it becomes the default on all your devices (kept in `data/prefs.json`). Without that, when the picker says **Default**, Digress uses `DEFAULT_MODEL` if it's set (`claude-opus-5-5` out of the box), otherwise the first model of the default connection. `LLM_PROVIDER` picks that connection: `claude-code`, `anthropic`, `chatgpt` or `openai-compat`. It defaults to `anthropic` when there's an API key and `claude-code` otherwise.

### Which model does what

Besides your replies, Digress makes a few calls of its own. Each uses one of two models:

| Call | Model | Effort |
| --- | --- | --- |
| Replies, takeaways, Continue and Retry | the thread's own model (see above) | the thread's |
| Flashcard drafts and **Fix…** on a card | the model of the branch the card comes from, with the conversation's context and document tools (a card from a conversation that isn't open: the model in the picker) | low |
| **Ask about Digress** | the model in the picker | low |
| Titles for conversations and branches | the fast model (below) | low |
| Search's **Describe it instead** | its own choice, in its row ("Asks: …"); by default the fast model, never a Gemini one unless that's all you have | low |

The **fast model** is Claude's Haiku, ChatGPT's Terra (the newest one listed; a "mini" or Luna model if there's no Terra) or Gemini's Flash-Lite, chosen by family:

- with only one family connected, that one's;
- otherwise the family the conversation's replies came from, if they all came from one;
- otherwise the family of the conversation's model (or of the picker's).

Titles: a conversation or branch starts out named by its first question. When its first reply ends, if that question is long or vague (over about 50 characters, or under three words), the fast model gets the question, the start of the reply and, for a branch, the passage you highlighted, and returns a short title. It never replaces a title you set yourself, or one that has changed since; if the topic isn't clear yet (the reply asked what you meant), it leaves the question as the title. Offline or without a model, nothing changes.

## Web search

The **Web** button in the top bar is off until you turn it on, and it applies to new replies only. When it's on:

- Claude Code gets only its `WebSearch` tool, the API gets Anthropic's server-side `web_search` tool, and ChatGPT gets OpenAI's hosted `web_search`. All of them run on the provider's side.
- Nothing fetches pages from your machine, and the model can't run code or touch files.
- Replies list the searches and sources they used. Source links are filtered to `http(s)`.

`MAX_SEARCHES` (default 5) caps searches per reply on the API path. `WEB_SEARCH=off` removes the button entirely.

## Documents from a link

Paste a link to a PDF, a Markdown or text file, or a web article into the **New from a document** dialog and the server downloads it; after that it's stored like an upload. Because the server does the fetching, it is strict:

- `http` and `https` only, and no user names or passwords in the link.
- Public internet addresses only: never this machine or your local network. This is checked when the name is looked up and again on every redirect, so a site can't redirect or re-point its name to get around it.
- It asks you first before opening an unencrypted `http` link, a bare IP address or an unusual port.
- It keeps only real PDFs, valid UTF-8 text and web pages, up to `MAX_UPLOAD_MB`.

**Web articles** (blog posts, essays, news) open in reader view. The page is handed to your browser as plain text, never shown as a page, so nothing on it runs. Your browser keeps just the article, using [Readability](https://github.com/mozilla/readability), the engine behind Firefox's reader view, and saves it as Markdown. From then on it works like any text document: highlight to branch, search, flashcards, and the model's document tools. Its links point where they did on the site.

Images aren't downloaded. Each one becomes a placeholder showing its description, with buttons to **load** it or **open the original** in a new tab. Loading goes through the same strict download, accepts only real PNG, JPEG, WebP or GIF files (no SVG), and keeps a copy with the conversation, so the site doesn't see you looking at it again. The model sees the placeholders as text. It can ask to see the pictures in a part of the article (`view_page`), but only the article's own image links, and an image from a link that needs your OK stays unloaded until you load it yourself.

Pages behind a login, or apps rather than articles, won't work: copy the text and paste it instead.

## Who can talk to the server

Digress has no login. Anything that can reach the server can read and change every conversation, so:

- It listens on `127.0.0.1` by default (`HOST`), which keeps other machines out.
- It only answers requests addressed to names it expects, which blocks DNS-rebinding tricks from websites open in your browser. Always allowed: `localhost`, `127.0.0.1`, `[::1]`, and the `HOST` address if it's a specific one. Add more with `ALLOWED_HOSTS`, comma separated; an entry starting with a dot matches every name under it. The default is `.ts.net`, for [Tailscale Serve](remote-access.md). Setting `ALLOWED_HOSTS` replaces the default, so include `.ts.net` yourself if you still want it, or set it to `none` to allow only the names above.
- It refuses requests whose `Origin` is another website, so a page can't make your browser post to it.

To reach it from other devices, see [remote-access.md](remote-access.md). Don't use `HOST=0.0.0.0` unless something in front of it handles authentication.

## Your data

Everything lives in `data/` (or `DATA_DIR`):

```
data/digress.db           SQLite database (conversations, layouts, flashcards, search index, prompts, skills)
data/files/<id>           uploaded documents and images (+ .meta.json)
data/keys.json            API keys added in Connections (readable only by you)
data/prefs.json           preferences shared by every device (the ☆ default model)
```

Older versions kept everything as JSON files in `data/convs/`, `data/cards/` and so on. The first start of a newer version copies them into `digress.db` and moves the old folders to `data/_legacy_json/`, which you can delete once you're happy.

A conversation you delete stays in the sidebar's Trash (marked `trashed` in `digress.db`) for 7 days, then the server deletes it for good, along with its search index and any uploaded file no other conversation or flashcard uses.

To back it up cleanly while Digress is running, snapshot the SQLite database (WAL mode may also have `digress.db-wal` / `digress.db-shm` alongside it) and copy `data/files/`:

```sh
sqlite3 data/digress.db ".backup /path/to/backup/digress.db"
cp -a data/files /path/to/backup/files
```

If Digress is stopped, copying the whole `data/` folder is enough. The folder is git-ignored.

## All settings

| Setting | Default | What it does |
|---|---|---|
| `LLM_PROVIDER` | `anthropic` with a key, else `claude-code` | Default connection: `claude-code`, `anthropic`, `chatgpt` or `openai-compat` |
| `DEFAULT_MODEL` | `claude-opus-5-5` | Model used when the picker says Default, unless you chose one with the ☆ in the app |
| `CLAUDE_BIN` | `claude` | Path to the Claude Code CLI |
| `AGY_BIN` | `agy` | Path to the Antigravity CLI (Google subscription via `agy acp`) |
| `CLAUDE_CODE_OAUTH_TOKEN` | | Token from `claude setup-token`, for headless machines |
| `ANTHROPIC_API_KEY` | | Use the Anthropic API for Claude |
| `ANTHROPIC_BASE_URL` | `https://api.anthropic.com` | API address |
| `GEMINI_API_KEY` | | Use Google's Gemini API (or add the key in Connections); `GOOGLE_API_KEY` works too |
| `GEMINI_API_BASE` | `https://generativelanguage.googleapis.com/v1beta` | Gemini API address |
| `OPENAI_COMPAT_API_KEY` | | Key for an OpenAI Chat Completions API (or add it in Connections) |
| `OPENAI_COMPAT_BASE_URL` | `https://api.openai.com/v1` | Base address for OpenAI-compatible `/v1/models` and `/v1/chat/completions` |
| `MAX_TOKENS` | `16000` | Longest reply on the API path |
| `CHATGPT_AUTH_FILE` | `~/.config/digress/chatgpt.json` | Where the ChatGPT sign-in is kept |
| `CHATGPT_LOGIN_PORT` | `1457` | Port for the one-time sign-in callback |
| `WEB_SEARCH` | on | `off` removes the Web button |
| `MAX_SEARCHES` | `5` | Searches per reply (API path) |
| `MAX_TOOL_CALLS` | `30` | Document tool calls (search, read, view) per reply |
| `MAX_CARD_CALLS` | `10` | Flashcards the model may suggest (`suggest_card`) per reply |
| `MAX_WIKI_WRITES` | `25` | Wiki edit tool calls per Wiki editor turn |
| `RUN_DETACH_MS` | `600000` (10 min) | How long a reply keeps going with no page watching before it's stopped and offers **Continue** |
| `LAYOUT_DAYS` | `90` | A device's saved layout for a conversation is forgotten after this many days unused |
| `PORT` | `8787` | Port to listen on |
| `HOST` | `127.0.0.1` | Address to listen on |
| `ALLOWED_HOSTS` | `.ts.net` | Extra names the server answers to (see above) |
| `DATA_DIR` | `./data` | Where conversations and documents are kept |
| `DIGRESS_PUBLIC_URL` | `https://digress.neejweej.workers.dev/` | Public viewer for self-contained and hosted links |
| `DIGRESS_SHARE_UPLOAD_URL` | unset | HTTPS endpoint for publishing encrypted snapshots |
| `DIGRESS_SHARE_UPLOAD_SECRET` | unset | Private bearer credential for that endpoint. Both upload settings are required to enable publishing. |
| `MAX_UPLOAD_MB` | `50` | Largest document, uploaded or from a link |

Publishing servers keep a local SQLite receipt (including the decryption key and source conversation/branch metadata, never sent to the snapshot host) for each new hosted snapshot. Open **Shared links** in Settings for titles, encrypted sizes, expiration dates, the total for listed shares, and buttons to update (or revive), copy, or retire a link. The list starts with uploads made after tracking was enabled. To update or retire a link in place, the snapshot host must accept an authenticated `PUT` (returning `{id, expires}`) and `DELETE` (returning HTTP 204, including when already gone) at the upload URL followed by `/ID`. Deploy the updated sharing Worker (`demo/shares-worker.mjs`) to enable in-place updates and retirement. Imported copies remain available.
