import "./helpers/hermetic-suite.mjs";
import { runTypescriptRegression } from "./pjan-77-test-runner.mjs";

// PJAN-159: behavioural coverage for src/notebook/module.ts and
// src/recipes/NotebookRecipe.ts. The bundled body lives in the .ts sibling and
// is built through the shared bundleSrc helper by the pjan-77 runner.
runTypescriptRegression("pjan-159-notebook-coverage-regressions.ts");
