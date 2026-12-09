// Standalone report view. No JS, endpoints, resources, or approvals.
const escape = value => String(value ?? "—").replace(/[&<>"']/g,
  character => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[character]);

export function renderOmegaAuditView(audit) {
  const verified = audit.status === "VERIFIED_LOCAL_RECORD";
  const rows = verified ? [
    ["Task",audit.receipt.taskId], ["Capability",audit.receipt.capabilityId],
    ["Rate",audit.receipt.result.rate], ["Input digest",audit.receipt.inputDigest],
    ["Receipt digest",audit.receipt.receiptDigest], ["Journal hash",audit.proof.entryHash]
  ] : [["Reason",audit.reason]];
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>OMEGA local receipt audit</title><style>
:root{color-scheme:light dark;font:1rem system-ui,sans-serif}main{max-width:60ch;margin:clamp(1rem,5vw,4rem) auto;padding:0 1rem}
dt{font-weight:700}dd{margin:0 0 1rem;overflow-wrap:anywhere}
</style></head><body><main><h1>OMEGA local receipt audit</h1>
<p><strong>${escape(audit.status)}</strong></p>
<p>Offline and read-only. No provider connection, authorization, external signature, or release approval.</p>
<dl>${rows.map(([key,value])=>`<dt>${escape(key)}</dt><dd>${escape(value)}</dd>`).join("")}</dl>
</main></body></html>`;
}
