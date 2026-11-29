/** Human labels. Unknown values (additive /v1 enums from a newer server) render as "Unknown (…)", never crash. */
const VERDICT: Record<
  string,
  { label: string; tone: "clean" | "victim" | "suspected" | "insufficient" }
> = {
  CLEAN: { label: "No position anomaly found", tone: "clean" },
  INTERFERENCE_VICTIM_JAMMING: { label: "Consistent with a GNSS jamming victim", tone: "victim" },
  INTERFERENCE_VICTIM_SPOOFING: { label: "Consistent with a GNSS spoofing victim", tone: "victim" },
  SELF_SPOOFING_SUSPECTED: {
    label: "Consistent with self-reported position manipulation",
    tone: "suspected",
  },
  DARK_ACTIVITY_SUSPECTED: { label: "Consistent with deliberate dark activity", tone: "suspected" },
  INSUFFICIENT_EVIDENCE: { label: "Insufficient evidence to decide", tone: "insufficient" },
};

export function verdictLabel(cls: string | null | undefined): { label: string; tone: string } {
  if (!cls) return { label: "Not assessed", tone: "insufficient" };
  return VERDICT[cls] ?? { label: `Unknown (${cls})`, tone: "insufficient" };
}

export const MATCH_CLASS: Record<string, string> = {
  matched: "Radar + AIS match",
  dark: "Radar target, no AIS",
  fake_position: "AIS, no radar target",
  undetermined: "Undetermined",
};
export const matchLabel = (c: string) => MATCH_CLASS[c] ?? `Unknown (${c})`;

export const fmtTime = (iso: string | null | undefined) =>
  iso ? `${iso.replace("T", " ").replace(/\.\d+Z$|Z$/, "")} UTC` : "–";
