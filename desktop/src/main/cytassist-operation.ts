import { WorkerOperation } from "./worker-operation";

export const CYTASSIST_CANCELED = "CytAssist operation canceled.";

export class CytAssistOperation extends WorkerOperation {
  constructor() { super("loci-cytassist-", CYTASSIST_CANCELED); }
}
