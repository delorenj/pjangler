import type { Command } from "commander";
import { lookupBinding, type BindingRequest } from "./lookup";

export function registerBindingCli(program: Command): void {
  program.command("binding").description("Read a certified session binding from Krebs")
    .option("--json", "Read request JSON on stdin and emit JSON")
    .action(async (options: { json?: boolean }) => {
      if (!options.json) { console.error("binding requires --json"); process.exitCode = 2; return; }
      const controller = new AbortController();
      let inputDone = false;
      const cancel = () => { controller.abort(); if (!inputDone) process.stdin.destroy(); };
      const inputTimer = setTimeout(cancel, 5000);
      process.once("SIGINT", cancel); process.once("SIGTERM", cancel);
      let bytes = 0;
      const chunks: Buffer[] = [];
      try {
        for await (const chunk of process.stdin) {
          const part = Buffer.from(chunk); bytes += part.length;
          if (bytes > 65536) { console.log(JSON.stringify({ status: "unknown", diagnostic: "input_oversized" })); process.exitCode = 2; return; }
          chunks.push(part);
        }
        inputDone = true; clearTimeout(inputTimer);
        if (controller.signal.aborted) { console.log(JSON.stringify({ status: "unknown", diagnostic: "cancelled" })); return; }
        let request: BindingRequest;
        try { request = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
        catch { console.log(JSON.stringify({ status: "unknown", diagnostic: "bad_request" })); process.exitCode = 2; return; }
        const result = await lookupBinding(request, { signal: controller.signal });
        console.log(JSON.stringify(result));
      } catch (error) {
        if (!controller.signal.aborted) throw error;
        console.log(JSON.stringify({ status: "unknown", diagnostic: "cancelled" }));
      } finally { clearTimeout(inputTimer); process.removeListener("SIGINT", cancel); process.removeListener("SIGTERM", cancel); }
    });
}
