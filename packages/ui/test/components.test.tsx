// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Button, StatusPill } from "../src";

afterEach(cleanup);

describe("StatusPill", () => {
  it.each(["PASS", "WARN", "BLOCK"] as const)(
    "shows %s as a word and an icon, not only a colour",
    (decision) => {
      const { container } = render(<StatusPill decision={decision} />);
      const pill = screen.getByRole("status");
      expect(pill.getAttribute("aria-label")).toMatch(new RegExp(decision, "i"));
      expect(pill.textContent?.toLowerCase()).toContain(decision.toLowerCase());
      expect(container.querySelectorAll("svg").length).toBe(1);
    },
  );

  it("says when a person has to decide", () => {
    render(<StatusPill decision="WARN" needsHuman />);
    expect(screen.getByRole("status").getAttribute("aria-label")).toBe("Decision: Warn, needs a human");
    expect(screen.getByText("needs a human")).toBeTruthy();
  });
});

describe("Button", () => {
  it("defaults to type=button so it never submits a form by accident", () => {
    render(<Button>Approve</Button>);
    expect(screen.getByRole("button", { name: "Approve" }).getAttribute("type")).toBe("button");
  });

  it("renders its child when asChild is set", () => {
    render(
      <Button asChild>
        <a href="/demo">Try the live demo</a>
      </Button>,
    );
    const link = screen.getByRole("link", { name: "Try the live demo" });
    expect(link.className).toContain("bg-accent");
  });
});
