import "./helpers/hermetic-suite.mjs";
import { runTypescriptRegression } from "./pjan-77-test-runner.mjs";

runTypescriptRegression("pjan-197-starvation-regressions.ts");
