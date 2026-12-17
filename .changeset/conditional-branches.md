---
"@anteriorai/srg-grammar": minor
"@anteriorai/srg-parser": minor
"@anteriorai/srg-compiler": minor
---

Add `if(condition, then, else)` to SRG expressions. Both coverage modes decide the condition first and ask only about the selected branch.

Python graph equality and hashing now preserve argument order for every aggregator because order affects which questions the solver asks.
