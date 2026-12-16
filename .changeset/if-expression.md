---
"@anteriorai/srg-compiler": minor
---

Add `if(condition, then)` and `if(condition, then, else)`. The branch the condition does not select is never asked, under `Coverage.REACHABLE` too. `if` is now a reserved operator name, and two graphs that differ only in argument order no longer compare equal.
