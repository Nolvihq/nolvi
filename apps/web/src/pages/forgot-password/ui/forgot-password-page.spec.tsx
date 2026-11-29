import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { NoSmtpCard } from "./forgot-password-page";

// Sans SMTP, la commande de réinitialisation est dans un bloc qui défile horizontalement : il doit
// être atteignable au clavier et nommé (axe scrollable-region-focusable, WCAG 2.1.1, G5).
describe("NoSmtpCard : bloc de commande accessible au clavier", () => {
  it("rend le bloc défilable focalisable, avec un rôle et un nom", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <NoSmtpCard />
      </MemoryRouter>,
    );

    const pre = html.match(/<pre[^>]*>/)?.[0] ?? "";
    expect(pre).toContain('tabindex="0"');
    expect(pre).toContain('role="region"');
    expect(pre).toMatch(/aria-label="[^"]+"/);
  });
});
