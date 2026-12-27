---
title: Favorites-Only Model Picker, Cleaner Goal Replies & Card Fixes
summary: RunCindy Web now keeps the model picker main list focused on your favorites, localizes permission file change summaries across all 12 languages, hides trailing internal status data in goal replies, preserves plain-text drafts in Input handoff cards, and fixes pooled quota and emoji clipping edge cases.
---

RunCindy Web brings improvements across the model picker, interactive cards, quota display, and text previews:

- **Favorites-only main list in the model picker**:
  - Matching the desktop app, the model picker's main list now shows only your favorited models instead of pinning unfavorited Antigravity Gemini models at the top; unfavorited models remain available under **Other models**.
  - When you have not favorited any models yet, the full list of available models is still shown directly.
- **Localized permission file lists and cleaner goal task replies**:
  - File change summaries inside **Permission** cards—including file counts, add/update/delete labels, and hidden file or character counts—now follow all 12 supported interface languages instead of mixing in Chinese text.
  - Goal task replies no longer expose trailing internal status JSON data, both in saved history and while streaming, while leaving ordinary JSON code blocks untouched.
- **Plain-text drafts preserved in Input handoff cards**:
  - Collapsing an **Input handoff** card or switching tasks and returning to the same step and target site or window now preserves non-sensitive plain text you already typed.
  - Password, verification code, email, username, phone number, URL, and terminal input fields are excluded from draft retention; plain-text drafts stay in page memory only and clear on submit, cancel, completion, or account switch.
- **Pooled quota accuracy and intact emoji previews**:
  - Pooled multi-account quota now keeps its healthy combined percentage when a temporarily throttled or cooling account is paired with one below 1% instead of dropping to `<1%`; if the computer supplying the usage overview disconnects or is removed, another online computer takes over smoothly and expired balance cache entries are no longer reused.
  - Folded turn headlines, message previews, and group-chat selection quote chips now truncate cleanly without leaving broken characters at emoji or rare-character boundaries.
