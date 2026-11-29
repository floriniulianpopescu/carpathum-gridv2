import { createHash } from "node:crypto";
import { VerdictCard, verdictLabel } from "@carpathum/ui";
import { render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { setApiBase } from "../src/lib/config";
import { pkcePair } from "../src/lib/pkce";

describe("labels", () => {
  test("unknown verdict classes from a newer server render, never crash", () => {
    expect(verdictLabel("SOMETHING_NEW").label).toBe("Unknown (SOMETHING_NEW)");
    expect(verdictLabel("CLEAN").label).toBe("No position anomaly found");
  });

  test("the verdict card always carries a text label (colour is never alone)", () => {
    render(
      <VerdictCard
        a={{
          illustrative: true,
          verdict_class: "DARK_ACTIVITY_SUSPECTED",
          confidence: "high",
          verdict: {
            class: "DARK_ACTIVITY_SUSPECTED",
            confidence: "high",
            summary: "S",
            policy_clause: "P2",
            policy_version: "v1.1",
            evidence_ids: [],
          },
        }}
      />,
    );
    expect(screen.getByText(/Consistent with deliberate dark activity/)).toBeTruthy();
    expect(screen.getByText("Illustrative scenario")).toBeTruthy();
  });
});

describe("PKCE", () => {
  test("verifier is 43 base64url chars and challenge is its S256", async () => {
    const { verifier, challenge } = await pkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
  });
});

describe("server setting", () => {
  test("http is only allowed for this machine", () => {
    expect(() => setApiBase("http://api.example.com")).toThrow(/https/);
    expect(() => setApiBase("http://127.0.0.1:8080")).not.toThrow();
    expect(() => setApiBase("https://api.example.com")).not.toThrow();
    expect(() => setApiBase("not a url")).toThrow();
  });
});
