import { useState } from "react";
import { type Desk, knownOriginal, request } from "./contracts";

/** Checking the managed file is explicit. A matching file alone says nothing
 * about a cluster, GPU, training runtime or a future attempt to reopen it. */
export function OriginalWeights({ desk }: { desk: Desk }) {
  const [message, setMessage] = useState("");
  function check() {
    setMessage("");
    desk.run("Checking local Cellpose-SAM weights…", async () => {
      const status = await request<{ profile: unknown; state: string }>(desk.api, "original");
      if (!knownOriginal(status.profile)) return "This worker could not confirm the original checkpoint.";
      if (status.state === "missing") return "Original weights missing. Install the April 2025 version in Model Zoo.";
      if (status.state === "invalid") return "This copy failed verification. Replace it in Model Zoo.";
      if (status.state !== "verified") return "This worker could not confirm the original checkpoint.";
      return "Original weights verified on this computer.";
    }, setMessage);
  }
  return <div className="cs-original-weights">
    <div className="cs-actions">
      <button type="button" disabled={!!desk.pending} onClick={check}>Check local weights</button>
      {desk.onOriginal && <button className="cs-inline" type="button" disabled={!!desk.pending}
        onClick={desk.onOriginal}>Open in Model Zoo</button>}
    </div>
    <p role="status">{message}</p>
  </div>;
}
