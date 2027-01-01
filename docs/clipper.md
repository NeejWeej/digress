# Browser Clipper extension

The **Digress Clipper** (`extension/`) is a small Manifest V3 browser extension for Chrome, Brave, Arc, and Edge that sends tweets, highlighted selections, or paywalled web articles straight into your Digress instance—without sharing logins or cookies with the server.

## Install (unpacked, no store needed)

1. Open `chrome://extensions` (or `brave://extensions` / `edge://extensions`).
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `extension/` folder in this repository.
4. Click the extension’s icon → **Settings**, and set **Digress URL** to your own server (e.g. `https://your-box.tailnet.ts.net` or `http://127.0.0.1:8787`).

## How to clip

- **On X / Twitter:**
  - Click the small **Digress branch icon** injected into any tweet’s action bar right from your scrolling feed (`Shift+Click` to jump straight to Digress), **or**
  - Right-click anywhere on a tweet → **Send to Digress**, which opens a submenu. Each item says both what to send and where:
    - **Send just this tweet** / **Send thread up to here**: where your site rule for X says (by default, the clippings conversation below).
    - **Add to current thread** ▸ *Just this tweet* / *Thread up to here*: into the message box of the pane you were last in (the selected card on the canvas; main if it was the document), in the Digress window you used last. Nothing is sent: add your question and press Send. Needs Digress open.
    - **Branch in current conversation** ▸ … : a new clipped branch in the conversation open in Digress.
    - **New document conversation** ▸ … : a new conversation with the tweet as its document.
  - By default, tweets clip as isolated branches into a **"Twitter clippings"** conversation in the background with a fading in-page confirmation toast (and an **Open** button). Each branch sends only that tweet or thread (plus quoted tweets and up to 4 images) to the model—never the rest of your clippings. Clipped items render as formatted Markdown with per-tweet headings and a **Show full / Show less** toggle at the top of the branch, and the model can cite passages from them inline with `[quote "…"]`.
  - **Promote or move any clipping:** Open a branch's `⋯` menu → **Promote or move** to graduate an exciting clip into its own dedicated conversation (optionally converting the tweets and inline images into the new conversation's Document + main thread—where existing `[quote "…"]` links automatically jump into the new Document pane without regenerating—or keeping it as a branch), or move related clippings into an existing topic conversation so you can fold them into the same Wiki. Non-clipped branches and pasted user messages also support **Extract to document** (with a Document text + First question split and a **Keep existing replies** toggle). You can keep or remove the original branch (moving flashcards preserves your review history).
- With several Digress tabs or windows open, clips go to the one you used most recently.
- **On any other website:**
  - Highlight text and right-click → **Send to Digress** → **Send selection or page** (or press `Alt+D`) to clip the selection, where the matching site rule says (or pick **Add to current thread**, **Branch in current conversation** or **New document conversation** from the same menu), or trigger it with nothing selected to send the full rendered page (including paywalled articles you’re logged into) through Digress’s reader view.
  - Click the toolbar icon to pick an **existing conversation** (or create a new one), choose **+ New clipped branch** (with an optional custom branch title) or drop the clip into an **existing branch** (it's put in that branch's message box as a quote, images attached, for you to send), add an optional question/note (`⌘/Ctrl+Enter` to send), or tick **Remember for `<site>`** to save a per-site rule in one click.

## Settings & per-site rules

In **Settings**, click **Detect open tab** or **Test** to connect to your Digress URL, choose your default X clip scope (**Single tweet** vs. **Thread up to clicked tweet**) (used by `Alt+D` and the tweet's branch icon; the right-click menu always asks) and whether to show in-page toasts, and add ordered rules mapping hostnames (`x.com`), wildcard subdomains (`*.substack.com`), or URL prefixes (`x.com/i/lists/123`) to either:

- **Branch in conversation** (with live conversation name suggestions; auto-creates the conversation if it doesn’t exist yet), or
- **New document conversation**,

plus whether to focus the Digress tab or clip silently in the background. Use ↑/↓ to reorder rules—first matching rule wins; everything else uses the default fallback rule.

## Clipping on Android (installed PWA)

When Digress is installed to your Android home screen from Chrome (over HTTPS, e.g. Tailscale Serve), **Digress** appears directly in Android’s native **Share** menu—no extra app or browser extension needed.

- **X / Twitter threads:** Scroll to the tweet where you want to stop, tap **Share → Digress**, and Digress opens an in-app Share Sheet while fetching that tweet and everything above it in the thread (plus quoted tweets and up to 4 images, with no X login required). By default it pre-selects **Thread up to here → Branch → Twitter clippings**; you can switch to **Just this tweet**, pick another conversation or existing branch, or expand **More options** to set a branch title, add a starting question, or remember a destination for that site on your phone.
- **Articles, PDFs, and plain text:** Sharing any web link defaults to **New document** (with a one-tap toggle to clip it as a **Branch** into any conversation instead). Sharing highlighted text with no URL clips it immediately as a branch.
- **Refreshing the Share menu:** If Digress was already installed before this update, uninstall the home-screen shortcut and tap **Install app** in Chrome again to register the Share target right away (your conversations live on the server, so nothing is lost).
