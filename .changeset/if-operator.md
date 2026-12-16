---
"@anteriorai/srg-compiler": minor
---

Add `if(condition, requirement)`, true when the condition is false and the requirement's value otherwise. The requirement is asked only when the condition holds, even under `Coverage.REACHABLE`. `SRG` equality now compares aggregator arguments in order, as the builder already did.
