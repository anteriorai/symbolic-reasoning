---
"@anteriorai/srg-types": minor
"@anteriorai/srg-grammar": minor
"@anteriorai/srg-parser": minor
"@anteriorai/srg-compiler": minor
---

Add `if(condition, then, else)` conditional expressions (`IfExpression` in the AST and `IfStrategy` in the SRG schema), with `true`/`false` literal branch support.

The runtime evaluates the condition first and asks only the selected branch under both `Coverage.MINIMAL` and `Coverage.REACHABLE`, excluding untaken branches from oracle context and reasoning traces.
