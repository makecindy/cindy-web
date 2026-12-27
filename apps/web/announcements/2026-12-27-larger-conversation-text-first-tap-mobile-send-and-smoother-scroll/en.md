---
title: Larger Unified Conversation Text, First-Tap Mobile Send & Smoother Scroll
summary: RunCindy Web now scales conversation text and inputs one step above UI controls at a single consistent size, sends or stops on the first tap while mobile keyboards are open, and keeps long-thread scrolling and detached typing smoother.
---

RunCindy Web brings improvements to conversation readability, mobile touch controls, and long-thread smoothness:

- **Larger, unified conversation and typing text**:
  - At every **Text size** setting (Small, Default, Large, Extra large, and Huge), conversation messages—task replies, automation and agent messages, group chats and thread replies, Markdown, code blocks, tables, and rich answers including full view—and conversation input fields now sit one step larger than UI chrome with no extra setting required.
  - Every conversation input (main composer, Home composer, new-task dialog, group composer, message editor, goal field, automation prompt, and interactive card fields) now matches the message body size so text no longer shrinks once sent (phones and touch screens keep a 16px floor for inputs—notably at **Small**—so iOS Safari does not auto-zoom on focus). Sidebars, top bars, settings, pickers, timestamps, chart labels, and tool, system, plan, and announcement cards remain on the UI scale.
- **First-tap Send and Stop while the mobile keyboard is open**:
  - Fixes an issue on mobile browsers (especially iOS Safari) where tapping Send while the on-screen keyboard was open only dismissed the keyboard and required a second tap. Send and Stop buttons across task threads, group chats, the new-task dialog, and the Home composer now activate on the first tap without jolting the composer upward mid-tap.
  - Active input-method composition commits cleanly before sending without double-sending, and the keyboard dismisses automatically once the message is accepted and the input clears, while desktop mouse hover tooltips and keyboard controls remain unchanged.
- **Steadier scroll anchoring and smoother detached typing**:
  - Tightens scroll-anchoring edge cases across task threads and group chats when content shrinks back within a single screen (preserving expanded details, message links, and active in-page search), during fine scroll adjustments in group chats, and when idle content grows.
  - Typing a draft while scrolled up reading earlier messages is now isolated from the transcript pane, avoiding repeated layout scans on every keystroke for more responsive typing in long threads.
