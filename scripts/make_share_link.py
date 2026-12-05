#!/usr/bin/env python3
"""Standalone, zero-dependency generator for Digress `#share=` import links and `.digress` files.

You can copy-paste this single file anywhere (e.g. into a Colab notebook, a coding agent's
workspace, or `~/.local/bin/`) — it uses only the Python 3 standard library.

HOW IT WORKS
------------
Digress imports conversations and flashcards directly from a URL `#fragment`:

    https://<your-digress-host>/#share=<base64url(gzip(json))>

Because the payload lives in the URL fragment, it is never sent to any external server and the
environment generating the link (such as a Colab runtime) needs ZERO network access to your
Digress server. Your browser is the bridge: clicking the link opens your Digress instance,
imports the conversation (and optional Markdown document), and drops every drafted flashcard
into Digress's Cards Inbox for spaced-repetition review.

- Clicking the same link twice is safe: Digress deduplicates by SHA-256 of the link.
- Cards that include `msg` (1-based message number) and `quote` display the quoted excerpt on
  the card and jump straight to that message when you click "Open in conversation ->".
- If the encoded token exceeds Digress's 64 KB URL cap, this script automatically falls back
  to writing a `.digress` file that you can drag-and-drop onto Digress instead.

USAGE (PYTHON)
--------------
    from make_share_link import make_share_link

    url = make_share_link(
        base_url="https://your-digress.example",  # or http://127.0.0.1:8788
        title="Raft Consensus Session",
        messages=[
            ("user", "Why does Raft randomize election timeouts?"),
            ("assistant", "Randomizing timeouts breaks symmetry so one candidate wins quickly."),
        ],
        cards=[
            {
                "front": "Why does Raft randomize election timeouts?",
                "back": "To break symmetry and avoid repeated split votes.",
                "msg": 2,
                "quote": "Randomizing timeouts breaks symmetry so one candidate wins quickly.",
            },
        ],
        doc_md="# Optional Markdown Notes\\n\\nAttached as a readable document in Digress.",
    )
    print(url)

USAGE (CLI / CODING AGENT)
--------------------------
Pass a JSON object via `--input session.json` or `--stdin`:

    python3 make_share_link.py --url https://your-digress.example --stdin <<'EOF'
    {
      "title": "Raft Consensus Session",
      "doc_md": "# Optional notes...",
      "messages": [
        {"role": "user", "text": "Why does Raft randomize election timeouts?"},
        {"role": "assistant", "text": "Randomizing timeouts breaks symmetry."}
      ],
      "cards": [
        {
          "front": "Why randomize election timeouts?",
          "back": "To break symmetry and prevent repeated split votes.",
          "msg": 2,
          "quote": "Randomizing timeouts breaks symmetry."
        }
      ]
    }
    EOF

    # Or always write a .digress file instead of a URL:
    python3 make_share_link.py --input session.json --out session.digress
"""

from __future__ import annotations

import argparse
import base64
import gzip
import json
import sys
from pathlib import Path
from typing import Any, Iterable

DIGRESS_VERSION = 1
SHARE_MAX_LEN = 65536
VALID_ROLES = ("user", "assistant", "note")


def build_payload(
    title: str,
    messages: Iterable[Any],
    cards: Iterable[Any] = (),
    doc_md: str | None = None,
    doc_name: str | None = None,
) -> dict[str, Any]:
    """Build a Digress v1 export payload passing ThreadOps.check()."""
    if not isinstance(title, str) or not title.strip():
        raise ValueError("title must be a non-empty string")

    order: list[str] = []
    msgs: dict[str, dict[str, Any]] = {}

    for idx, item in enumerate(messages, start=1):
        if isinstance(item, dict):
            role = item.get("role")
            text = item.get("text") if item.get("text") is not None else item.get("content")
        elif isinstance(item, (tuple, list)) and len(item) == 2:
            role, text = item
        else:
            raise ValueError(f"message #{idx} must be (role, text) or {{'role', 'text'}}")

        if role not in VALID_ROLES:
            raise ValueError(f"message #{idx} has invalid role {role!r}; expected one of {VALID_ROLES}")
        if not isinstance(text, str) or not text.strip():
            raise ValueError(f"message #{idx} text must be a non-empty string")

        mid = f"m{idx}"
        order.append(mid)
        msgs[mid] = {"id": mid, "role": role, "thread": "main", "content": text}

    if not order:
        raise ValueError("messages must contain at least one message")

    conv: dict[str, Any] = {
        "id": "c1",
        "title": title.strip(),
        "threads": {"main": {"id": "main", "title": "Main"}},
        "order": {"main": order},
        "msgs": msgs,
    }
    if doc_md is not None and str(doc_md).strip():
        conv["doc"] = {
            "kind": "md",
            "name": (doc_name or f"{title.strip()}.md"),
            "text": str(doc_md),
        }

    card_list: list[dict[str, Any]] = []
    for idx, item in enumerate(cards, start=1):
        if isinstance(item, dict):
            front = item.get("front")
            back = item.get("back")
            msg_num = item.get("msg")
            quote = item.get("quote")
        elif isinstance(item, (tuple, list)) and len(item) in (2, 3, 4):
            front = item[0]
            back = item[1]
            msg_num = item[2] if len(item) >= 3 else None
            quote = item[3] if len(item) >= 4 else None
        else:
            raise ValueError(f"card #{idx} must be a dict or (front, back[, msg[, quote]]) tuple")

        if not isinstance(front, str) or not front.strip():
            raise ValueError(f"card #{idx} front must be a non-empty string")
        if not isinstance(back, str) or not back.strip():
            raise ValueError(f"card #{idx} back must be a non-empty string")

        card: dict[str, Any] = {
            "conv": "c1",
            "thread": "main",
            "front": front.strip(),
            "back": back.strip(),
        }

        mid: str | None = None
        if msg_num is not None:
            if isinstance(msg_num, int) and 1 <= msg_num <= len(order):
                mid = f"m{msg_num}"
            elif isinstance(msg_num, str) and msg_num in msgs:
                mid = msg_num
            else:
                raise ValueError(
                    f"card #{idx} msg={msg_num!r} out of range (expected 1..{len(order)})"
                )
            card["at"] = {"thread": "main", "msg": mid}

        if isinstance(quote, str) and quote.strip():
            q: dict[str, Any] = {"text": quote.strip()}
            if mid:
                q["msg"] = mid
            card["quote"] = q

        card_list.append(card)

    return {
        "digress": DIGRESS_VERSION,
        "conversations": [conv],
        "cards": card_list,
    }


def encode_payload(payload: dict[str, Any]) -> tuple[bytes, str]:
    """Return (gzipped_bytes, base64url_token_without_padding)."""
    raw = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    gz = gzip.compress(raw, compresslevel=9, mtime=0)
    token = base64.urlsafe_b64encode(gz).decode("ascii").rstrip("=")
    return gz, token


def make_share_link(
    base_url: str,
    title: str,
    messages: Iterable[Any],
    cards: Iterable[Any] = (),
    doc_md: str | None = None,
    doc_name: str | None = None,
    fallback_file: str | Path | None = "session.digress",
) -> str:
    """Build a `#share=` URL, or write a `.digress` file if the payload exceeds 64 KB."""
    payload = build_payload(title=title, messages=messages, cards=cards, doc_md=doc_md, doc_name=doc_name)
    gz, token = encode_payload(payload)
    if len(token) > SHARE_MAX_LEN:
        if fallback_file is None:
            raise ValueError(f"Encoded share token is {len(token)} chars (max {SHARE_MAX_LEN}).")
        out_path = Path(fallback_file)
        out_path.write_bytes(gz)
        return str(out_path)
    return f"{base_url.rstrip('/')}/#share={token}"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Generate a Digress #share= import URL (or .digress file) from JSON.",
    )
    parser.add_argument("--url", default="http://127.0.0.1:8788", help="Base URL of your Digress server")
    src = parser.add_mutually_exclusive_group(required=True)
    src.add_argument("--input", "-i", type=Path, help="Path to JSON file with title, messages, cards, doc_md?")
    src.add_argument("--stdin", action="store_true", help="Read input JSON from stdin")
    parser.add_argument("--out", "-o", type=Path, help="Always write a .digress file instead of printing a URL")
    parser.add_argument(
        "--fallback-file",
        type=Path,
        default=Path("session.digress"),
        help="File to write if the encoded URL exceeds 64 KB (default: session.digress)",
    )
    args = parser.parse_args(argv)

    raw_text = sys.stdin.read() if args.stdin else args.input.read_text(encoding="utf-8")
    data = json.loads(raw_text)
    payload = build_payload(
        title=data["title"],
        messages=data.get("messages", []),
        cards=data.get("cards", []),
        doc_md=data.get("doc_md"),
        doc_name=data.get("doc_name"),
    )
    gz, token = encode_payload(payload)

    if args.out:
        args.out.write_bytes(gz)
        print(f"Wrote {args.out} ({len(gz)} bytes)")
        return 0

    if len(token) > SHARE_MAX_LEN:
        args.fallback_file.write_bytes(gz)
        print(
            f"Payload exceeded {SHARE_MAX_LEN} chars ({len(token)}); wrote {args.fallback_file} instead.",
            file=sys.stderr,
        )
        print(str(args.fallback_file))
        return 0

    print(f"{args.url.rstrip('/')}/#share={token}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
