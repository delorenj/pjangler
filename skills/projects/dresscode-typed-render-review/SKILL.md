---
name: dresscode-typed-render-review
description: "Use for typed renderer reviews. Probe numeric notation."
---

# Typed dashboard review

- Reproduce numeric formatting through the actual `dresscode render` CLI on private JSON, TOML and YAML fixtures; test ordinary fractions, integral floats, integers and positive/negative exponent-form values whose magnitude makes JavaScript stringify with an exponent. Appending `.0` to the whole exponent string makes invalid numeric text; the decimal marker belongs in its significand.
- Compare the visible numeric text and the embedded field's measured type/value, then run the same fixture through an archived baseline before calling it a regression. A preserved data island does not excuse a misleading visible value.
- Inspect scalar arrays separately from scalar fields: the current array IR does not retain each numeric element's lexical integer/float type, so do not infer an element's original type from its JavaScript number or report that inherited representation limit as a new scalar-rendering regression.
- Open a real CLI-generated artifact for browser checks as well as running the in-process render smoke, because a green renderer-only browser test does not exercise CLI output generation.
- Keep optional CDP smoke and a specifically required kapture walkthrough as separate receipts; CDP success cannot satisfy an explicitly named browser-tool acceptance criterion. Report a file-navigation policy refusal honestly rather than substituting an HTTP page or calling the walkthrough passed.
- Read network and console events after the last keyboard/theme action when claiming the entire walkthrough is clean; checking only immediately after load proves only that earlier interval.
