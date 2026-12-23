---
"@taeyoon0137/bodygroovn": patch
---

Fix the local server closing the connection without an answer when a request takes longer than its time limit. It now reports a timeout error.
