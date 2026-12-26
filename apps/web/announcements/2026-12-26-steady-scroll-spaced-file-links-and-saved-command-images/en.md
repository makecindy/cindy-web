---
title: Steadier Scroll, Spaced File Links, Saved Command Images & <1% Quota
summary: RunCindy Web now keeps your reading position steady during live chat updates, stops concurrent running tasks from jumping order, opens local file links containing spaces, previews command images on reopened tasks before expanding steps, and shows sub-1% remaining quota as <1%.
---

RunCindy Web brings improvements to reading stability, file links, saved command media, and quota clarity:

- **Steadier chat scrolling and stable task ordering**:
  - Reading earlier messages in task threads and group chats no longer jumps during streaming output, expanding or collapsing steps, or loading older history; a gentle upward trackpad or touch scroll immediately detaches from follow-bottom without snapping back.
  - Multiple concurrently running tasks no longer bounce around in the sidebar, Home, Projects, or Buddy lists as live progress updates arrive—ordering stays anchored to actual activity boundaries such as sending a message or completing a turn, while running indicators and the **Running** filter continue updating live.
- **Open local file links containing raw spaces**:
  - Assistant links and images pointing to local paths with spaces (`file://` URLs, macOS/Linux absolute paths, `~/`, and Windows paths—including line numbers, parentheses, and titles) now render as clickable file links and open directly in preview across replies, question cards, and plan cards.
  - Unfinished local links show only their text label while streaming until closed, and files that cannot be opened display only their label or file name.
- **Command images in reopened tasks and `<1%` remaining quota**:
  - When reopening a past task, command-generated images (up to 4) now appear directly beneath collapsed steps without needing to expand details first; expanding moves each image to its step without duplication, and images already shown in the reply body are not repeated (requires an updated desktop host).
  - Remaining quota above 0% and below 1% now displays as `<1%` across **Usage**, the task sidebar, and the model picker instead of rounding to `0%` or `1%`; pooled accounts only show `0%` once every account is exhausted.
- **Draft previews, tables & appearance fixes**:
  - Collapsed excerpts and group thread previews cleanly unwrap draft text without leaking fence markup; shared assistant replies with wide tables inside self bubbles keep their full layout; plugin views and dark mail previews repaint immediately on color palette switches; and panel resize drags clean up cleanly on layout changes or non-primary button presses.
