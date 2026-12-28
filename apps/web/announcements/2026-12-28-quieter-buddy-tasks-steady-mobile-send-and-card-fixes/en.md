---
title: Quieter Buddy Tasks, Steady Mobile Send & Card Polish
summary: RunCindy Web now separates finished unread tasks from "Need you" in Buddy task lists, stops replaying all activity on task switches, keeps mobile chats on the latest message as the keyboard closes, and polishes rich answers, quotes, and scroll edge cases.
---

RunCindy Web brings improvements to Buddy task lists, mobile post-send scrolling, and card readability:

- **Quieter Buddy task lists and lighter task switching**:
  - In a Buddy's task list, the **Need you** count, bold titles, and top priority placement now apply only to tasks waiting for your input or failed. Finished unread tasks (and team sub-tasks following the same rule) sort chronologically alongside read tasks with a softer blue dot and a **Completed, unread** tooltip; opening one still clears its unread mark, pinned tasks keep their own section, and All tasks, Home, and the Buddy strip behave as before.
  - Switching tasks over a healthy connection no longer forces a full activity replay across every task, keeping navigation quieter and snappier.
- **Mobile chats stay on the latest message after sending**:
  - Fixes a mobile issue where sending a message in task threads or Buddy group chats left the view above the message just sent with the **Scroll to bottom** button visible while the keyboard closed. Both chats now stay on the latest message as the software keyboard dismisses (including guarding against iOS Safari focus-loss jumps), while a deliberate upward scroll still takes over right away.
  - Buddy groups opened at their first unread message keep that position through viewport resizes without prematurely sending read receipts, and taller viewports automatically load older history when space opens up.
- **Rich answers, touch input, and card fixes**:
  - Aligns expanded rich answers, rich-answer form fields, and monospace card text boxes with the unified conversation text size and mobile 16px anti-zoom floor; keeps the mobile keyboard open when an attachment-only draft remains in the composer, and recovers cleanly if a mobile browser drops an input-method end event in group chat.
  - Improves collapsed excerpt and group preview parsing (including pending quoted bot replies), fixes cost and usage crediting after hidden goal-status turns without hiding ordinary JSON while streaming, unifies **Input handoff** terminal draft cleanup, and refines short-thread scroll locking across in-page Find, message deep links, and folded Buddy unread replies.
