---
title: Framed Draft Cards, Waiting Worker Alerts & ⌘/Ctrl + Enter Send Default
summary: RunCindy Web now frames draft blocks in assistant replies as collapsible cards with one-click copy, surfaces tasks whose Worker is waiting for approval or an answer under Need you with direct open from Home, and defaults the send shortcut to ⌘/Ctrl + Enter always.
---

RunCindy Web brings three workflow and usability updates:

- **Framed draft cards in assistant replies**:
  - Draft blocks inside assistant replies (such as emails, announcements, or copy drafts) now appear inside a collapsible **Draft** card with its own title, optional reading width and alignment, and a one-click copy button with copied/failed feedback.
  - Selecting text across a reply skips the card header chrome so copied text stays clean; user messages, plans, and prompts continue showing those blocks as code. Group chats also display a localized notice when a member’s model cannot reply in chat-only mode without tools.
- **Show tasks whose Worker is waiting for you**:
  - When a Worker in a multi-agent task pauses for your approval or asks a question, its task now counts under **Need you** on Home, in the sidebar count and filter, and on the navigation indicator.
  - The Home card previews that Worker’s latest message and opens the Worker directly—unless the Lead itself also has an open approval or question, in which case the card opens the Lead. In the sidebar, the Lead row carries the mark only while its Workers are folded; once unfolded, the waiting Worker’s own row carries it. Workers that finished, have unread replies, or failed still do not mark their Lead.
- **Default send shortcut changed to `⌘/Ctrl + Enter` always**:
  - **Settings → General → Send shortcut** now defaults to **`⌘/Ctrl + Enter` always** instead of multiline prompts only, so plain `Enter` always starts a new line across Home, Buddy, task, new-task, group, and Worker inputs (on-screen keyboards continue inserting a new line).
  - Users who previously chose a shortcut keep their saved preference unchanged, and anyone on the new default can switch back anytime in Settings.
