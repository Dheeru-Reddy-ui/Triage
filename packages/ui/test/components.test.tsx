// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Button, Field, Input, StatusPill } from "../src";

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

describe("Field", () => {
  it("ties the label and the hint to the control", () => {
    render(
      <Field label="Organization" hint="Your team's name">
        {(p) => <Input {...p} />}
      </Field>,
    );
    const input = screen.getByLabelText("Organization");
    expect(input.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.getElementById(input.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
      "Your team's name",
    );
  });

  it("marks the control invalid and announces the error", () => {
    render(
      <Field label="Password" error="At least 12 characters">
        {(p) => <Input type="password" {...p} />}
      </Field>,
    );
    expect(screen.getByLabelText("Password").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").textContent).toBe("At least 12 characters");
  });
});
