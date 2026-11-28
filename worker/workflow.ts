import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { StepRunner } from "../src/agent/types";
import type { Env } from "./env";
import { pipelineDeps, processQuestion } from "./pipeline";

/** One question, one Workflow instance (its id is the question id). Each model and tool call is a durable step. */
export class AskWorkflow extends WorkflowEntrypoint<Env, { id: string }> {
  async run(event: WorkflowEvent<{ id: string }>, step: WorkflowStep): Promise<void> {
    const runner: StepRunner = (name, fn) =>
      step.do(
        name,
        { retries: { limit: 2, delay: "2 seconds", backoff: "exponential" }, timeout: "2 minutes" },
        fn as () => Promise<any>,
      );
    // Resolved inside processQuestion's try, so a missing setup marks the question failed instead of leaving it pending.
    await processQuestion(this.env, event.payload.id, runner, (cfg) => pipelineDeps(this.env, cfg));
  }
}
