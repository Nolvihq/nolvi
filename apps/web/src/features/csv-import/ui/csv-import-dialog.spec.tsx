
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CsvImportDialog } from "./csv-import-dialog";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock("@/shared/ui/dialog", () => ({
  Dialog: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogFooter: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
}));

function render(): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <CsvImportDialog open onOpenChange={() => undefined} />
    </QueryClientProvider>,
  );
}

describe("CsvImportDialog", () => {
  it("renders the CSV pick-file text inside a button", () => {
    const html = render();

    expect(html).toMatch(
      /<button type="button"[^>]*>organisations:import\.pick_file<\/button>/,
    );
  });

  it("renders the file input as a sibling of the pick-file button", () => {
    const html = render();

    expect(html).toMatch(
      /<\/button><input[^>]*type="file"/,
    );
  });
});
