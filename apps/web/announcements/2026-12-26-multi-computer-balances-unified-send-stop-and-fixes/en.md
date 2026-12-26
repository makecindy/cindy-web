---
title: Multi-Computer Balances, Unified Send/Stop Button & UX Refinements
summary: RunCindy Web now gathers provider balances from every online computer in Usage, streamlines the composer into a single shared Send/Stop button, surfaces active automatic runs under Running, and fixes several keyboard, layout, and display edge cases.
---

RunCindy Web brings updates to multi-computer usage tracking, composer controls, and everyday polish:

- **Provider balances from every online computer in Usage**:
  - **Usage** now reads provider balances (such as DeepSeek) from every online computer rather than stopping at one, naming the reporting computers on each row. Matching balances with the same provider, currency, and exact amount merge into one row with computer names listed together, while differing amounts stay on separate rows.
  - Offline computers keep their last-read balance and timestamp for up to 7 days and refresh once back online if the reading is older than 5 minutes; a slow or failing computer no longer blocks balances from other computers.
- **One shared composer button for Send and Stop**:
  - Running tasks no longer crowd multiple buttons in the bottom-right corner of the composer, keeping the live token-rate meter visible on narrow screens: **Stop** appears only while a task is running and the composer is empty, and switches to **Send** as soon as you enter text or attach a file (including uploading or failed attachments), queuing messages sent mid-run.
  - Direct steering from the composer and its `Alt+Enter` shortcut have been removed (steering queued messages from the queue strip is unchanged), and a 500 ms double-tap guard prevents a quick second tap from accidentally triggering the opposite action.
- **Active automatic runs shown under Running**:
  - Tasks executing a scheduled or automatic run now appear under **Running** while active and return to their prior position once finished.
- **Keyboard, preview & display refinements**:
  - Holding `Enter` or number keys on question cards, withdrawn questions, and secure input cards no longer repeats submissions or toggles options (Left/Right arrow keys still repeat to move between questions), and clipped titles, previews, collapsed steps, question summaries, and navigation labels keep emoji whole.
  - Interrupted panel width drags (when the window loses focus, the page hides, or the pointer returns with the button already released) cancel cleanly and restore the prior width instead of sticking to the cursor; sub-minute and uneven automation intervals display accurately (such as `Every 30s`, without rounding 90 seconds to 2 minutes); in-thread find handles Turkish and Greek case folding; the compacting indicator clears as soon as the reply begins; encrypted file preview failures remind you to check Agent-Net on the device; Claude live token hover notes that counts cover uncached input plus all output; and turn costs round consistently at half a cent.
